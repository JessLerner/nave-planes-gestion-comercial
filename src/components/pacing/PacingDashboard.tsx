import { useEffect, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { calculatePacing, calculateTeamTarget, calculateWorkingDays } from '../../utils/businessLogic';
import { argentinaDate } from '../../utils/commercialPeriod';

type Team = { id: string; name: string; supervisor: string | null; manager: string | null; target_override: number | null };
type Seller = { id: string; team_id: string; name: string; individual_target: number | null };
type Sale = { team_id: string; seller_id: string | null; brand: string; count: number };
type Report = {
  teams: Team[];
  sellers: Seller[];
  sales: Sale[];
  today: string;
  month: string;
  periods: { id: string; start: string; end: string }[];
  period: { start: string; end: string; target: number | null; open: boolean };
};
type Result = { requestKey: string; token: string } & ({ report: Report } | { error: string });

const field = 'min-w-0 rounded border border-slate-700 bg-slate-900 px-3 py-2 text-white';
const cell = 'px-4 py-3 text-right tabular-nums';
const formatDate = (date: string) => date.split('-').reverse().join('/');
const section = 'overflow-hidden rounded-xl border border-slate-800 bg-slate-900';

export function PacingDashboard() {
  const { session } = useAuth();
  const token = session?.access_token;
  const [today, setToday] = useState(() => argentinaDate());
  const [pickedMonth, setPickedMonth] = useState('');
  const [selectedPeriod, setSelectedPeriod] = useState<{ month: string; id: string }>();
  const [teamId, setTeamId] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<Result>();
  const month = pickedMonth || today.slice(0, 7);
  const periodId = selectedPeriod?.month === month ? selectedPeriod.id : '';
  const requestKey = `${month}/${periodId}/${today}/${refresh}`;

  useEffect(() => {
    const updateDate = () => setToday(argentinaDate());
    const reload = () => setRefresh(value => value + 1);
    const timer = window.setInterval(updateDate, 60_000);
    window.addEventListener('focus', updateDate);
    window.addEventListener('naveplan:roster-updated', reload);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', updateDate);
      window.removeEventListener('naveplan:roster-updated', reload);
    };
  }, []);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ month });
    if (periodId) params.set('period', periodId);
    fetch(`/api/commercial-performance?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
      cache: 'no-store',
    }).then(async response => {
      const payload = await response.json();
      if (controller.signal.aborted) return;
      setResult(response.ok
        ? { requestKey, token, report: payload as Report }
        : { requestKey, token, error: payload.message || 'No se pudo cargar el tablero.' });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ requestKey, token, error: 'No se pudo cargar el tablero.' });
    });
    return () => controller.abort();
  }, [month, periodId, requestKey, token]);

  const current = token && result?.token === token && result.requestKey === requestKey ? result : undefined;
  const report = current && 'report' in current ? current.report : undefined;
  const periods = result && result.token === token && 'report' in result && result.report.month === month
    ? result.report.periods : [];
  const selectedTeam = report?.teams.some(team => team.id === teamId) ? teamId : '';

  return (
    <div className="space-y-5">
      <div className={`${section} flex flex-wrap items-end justify-between gap-4 p-4 sm:p-5`}>
        <div>
          <h2 className="text-lg font-semibold text-white">Resultados del período</h2>
          <p className="text-sm text-slate-400">Ventas registradas en Operaciones</p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-sm text-slate-300">
            Mes
            <input type="month" className={field} value={month} min="2000-01" max="2099-12"
              onChange={event => {
                setPickedMonth(event.target.value);
                setSelectedPeriod(undefined);
              }} />
          </label>
          {periods.length > 0 && (
            <label className="grid gap-1 text-sm text-slate-300">
              Período
              <select className={field} value={periodId} onChange={event => {
                setSelectedPeriod({ month, id: event.target.value });
              }}>
                <option value="">Automático</option>
                <option value="calendar">Mes calendario</option>
                {periods.map(period => (
                  <option key={period.id} value={period.id}>
                    {formatDate(period.start)} al {formatDate(period.end)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {report && report.teams.length > 1 && (
            <label className="grid gap-1 text-sm text-slate-300">
              Equipo
              <select className={field} value={selectedTeam} onChange={event => setTeamId(event.target.value)}>
                <option value="">Todos mis equipos</option>
                {report.teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
              </select>
            </label>
          )}
          <button type="button" className={field} onClick={() => {
            setToday(argentinaDate());
            setPickedMonth('');
            setSelectedPeriod(undefined);
          }}>Mes actual</button>
          <button type="button" className={field} onClick={() => setRefresh(value => value + 1)}>Actualizar</button>
        </div>
      </div>
      {!current && <p role="status" className="text-slate-300">Cargando resultados…</p>}
      {current && 'error' in current && <p role="alert" className="text-red-300">{current.error}</p>}
      {report && <Results report={report} teamId={selectedTeam} />}
    </div>
  );
}

function Results({ report, teamId }: { report: Report; teamId: string }) {
  const { period, today } = report;
  const teams = report.teams.filter(team => !teamId || team.id === teamId);
  const sellers = report.sellers.filter(seller => !teamId || seller.team_id === teamId);
  const sales = report.sales.filter(sale => !teamId || sale.team_id === teamId);
  const days = calculateWorkingDays(period.start, period.end, today);
  const elapsed = today < period.start ? 0 : days.elapsedWorkingDays;
  const count = (entries: Sale[]) => entries.reduce((total, sale) => total + sale.count, 0);
  const teamRows = teams.map(team => {
    const size = sellers.filter(seller => seller.team_id === team.id).length;
    const target = team.id !== 'exception' && period.open && period.target !== null && (period.target > 0 || Number(team.target_override) > 0)
      ? calculateTeamTarget(period.target, size, Number(team.target_override))
      : null;
    return { ...team, size, target, sales: count(sales.filter(sale => sale.team_id === team.id)) };
  });
  const target = teamRows.length && teamRows.every(team => team.target !== null)
    ? teamRows.reduce((total, team) => total + (team.target ?? 0), 0)
    : null;
  const totalSales = count(sales);
  const pace = target !== null && elapsed > 0
    ? calculatePacing(totalSales, target, elapsed, days.totalWorkingDays)
    : null;
  const salesBySeller = new Map<string, number>();
  const sellerKey = (seller: Seller) => `${seller.team_id}/${seller.id}`;
  for (const sale of sales) {
    if (sale.seller_id) {
      const key = `${sale.team_id}/${sale.seller_id}`;
      salesBySeller.set(key, (salesBySeller.get(key) ?? 0) + sale.count);
    }
  }
  const productivity = [0, 0, 0];
  for (const seller of sellers) productivity[Math.min(2, salesBySeller.get(sellerKey(seller)) ?? 0)]++;
  const brands = new Map<string, number>();
  for (const sale of sales) brands.set(sale.brand, (brands.get(sale.brand) ?? 0) + sale.count);
  const unassigned = count(sales.filter(sale => sale.seller_id === null));
  const stats = [
    ['Ventas acumuladas', totalSales],
    ['Objetivo', target ?? 'Sin meta disponible'],
    ['Cumplimiento', pace ? `${pace.targetAchievementPct}%` : '—'],
    ['Proyección al cierre', pace?.projectedSales ?? '—'],
  ];

  return (
    <>
      <p className="text-sm text-slate-300">
        {formatDate(period.start)} al {formatDate(period.end)}
        {period.target === null ? ' · Consulta por mes calendario' : ` · ${elapsed} de ${days.totalWorkingDays} días hábiles`}
      </p>
      {teams.length === 0 ? <p role="status">No hay equipos comerciales en tu alcance.</p> : (
        <>
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {stats.map(([label, value]) => (
              <div key={label} className={`${section} p-4`}>
                <dt className="text-sm text-slate-400">{label}</dt>
                <dd className="mt-1 text-lg font-semibold text-white">{value}</dd>
              </div>
            ))}
          </dl>
          {totalSales === 0 && <p className="text-sm text-slate-300">Sin ventas registradas para este período y alcance.</p>}
          {pace && <p className="text-sm text-slate-300">
            Ritmo actual: {pace.dailyPace} ventas por día hábil
            {elapsed < days.totalWorkingDays && ` · Ritmo necesario: ${pace.requiredDailyPace}`}
          </p>}
          {unassigned > 0 && <p className="text-sm text-slate-300">
            {unassigned} ventas están incluidas en el total por equipo y no tienen un vendedor visible en este alcance.
          </p>}
          <section className={section} aria-labelledby="commercial-teams">
            <h3 id="commercial-teams" className="p-4 font-semibold">Equipos</h3>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-800 text-slate-300">
                  <tr><th scope="col" className="px-4 py-3 text-left">{period.open ? 'Equipo y responsables' : 'Equipo registrado'}</th>
                    {[period.open ? 'Vendedores activos' : 'Vendedores visibles con ventas', 'Ventas', 'Objetivo', 'Proyección'].map(label => <th key={label} scope="col" className={cell}>{label}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {teamRows.map(team => (
                    <tr key={team.id}>
                      <th scope="row" className="px-4 py-3 text-left font-medium">
                        {team.name}
                        {period.open && team.supervisor && <span className="block text-xs text-slate-400">
                          {team.supervisor}{team.manager && ` · ${team.manager}`}
                        </span>}
                      </th>
                      <td className={cell}>{team.size}</td><td className={cell}>{team.sales}</td>
                      <td className={cell}>{team.target ?? '—'}</td>
                      <td className={cell}>{team.target !== null && elapsed > 0
                        ? calculatePacing(team.sales, team.target, elapsed, days.totalWorkingDays).projectedSales : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <section className={section} aria-labelledby="commercial-sellers">
            <h3 id="commercial-sellers" className="p-4 font-semibold">{period.open ? "Vendedores activos" : "Vendedores con ventas atribuidas"}</h3>
            {period.open && sellers.length > 0 && (
              <p className="px-4 pb-3 text-sm text-slate-300">
                {productivity[0]} sin ventas · {productivity[1]} con 1 venta · {productivity[2]} con 2 o más
              </p>
            )}
            {sellers.length === 0 ? <p className="px-4 pb-4 text-sm text-slate-300">Sin vendedores visibles para este período y equipo.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-800 text-slate-300">
                    <tr><th scope="col" className="px-4 py-3 text-left">Vendedor</th><th scope="col" className={cell}>Ventas</th><th scope="col" className={cell}>Meta individual</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {sellers.map(seller => (
                      <tr key={sellerKey(seller)}>
                        <th scope="row" className="px-4 py-3 text-left font-medium">
                          {seller.name}
                          <span className="block text-xs text-slate-400">{teams.find(team => team.id === seller.team_id)?.name}</span>
                        </th>
                        <td className={cell}>{salesBySeller.get(sellerKey(seller)) ?? 0}</td>
                        <td className={cell}>{period.open && Number(seller.individual_target) > 0 ? seller.individual_target : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          {brands.size > 0 && <section className={`${section} p-4`}>
            <h3 className="font-semibold">Ventas por marca</h3>
            <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-300">
              {[...brands].sort(([first], [second]) => first.localeCompare(second, 'es')).map(([brand, value]) => (
                <li key={brand}>{brand} <strong className="text-white">{value}</strong></li>
              ))}
            </ul>
          </section>}
        </>
      )}
    </>
  );
}
