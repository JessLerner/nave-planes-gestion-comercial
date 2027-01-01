import { SellerTotalEditor } from './SellerTotalEditor';
import { COMMERCIAL_STAGES, commercialStageProgress, type CommercialGoalsReport, type CommercialStage } from '../../utils/commercialGoals';
import { LevelMetrics } from './LevelMetrics';
import { AdministrativeOverview } from './AdministrativeOverview';
import { useEffect, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { FoxCommercialCutPanel } from './FoxCommercialCutPanel';
import { CommercialGoalsPanel } from './CommercialGoalsPanel';
import { GoalOverview } from './GoalOverview';
import { effectiveTeamTotalGoal, type TotalGoalRevision } from './TotalGoalControls';
import { calculateTeamTarget, calculateWorkingDays } from '../../utils/businessLogic';
import { useOperationalCalendar } from '../../context/OperationalCalendarContext';
import { periodState } from '../../utils/operationalCalendar';
import { configuredCommercialTarget, commercialIndicators, salesTeamTarget } from '../../utils/commercialIndicators';

type Team = { id: string; name: string; supervisor: string | null; manager: string | null; manager_id: string | null; target_override: number | null };
type Seller = { id: string; team_id: string; name: string; individual_target: number | null };
type Sale = { team_id: string; seller_id: string | null; brand: string; count: number };
export type Report = {
  sales_coverage_certified?: boolean;
  globalCantadas?: { total: number; withoutTeam: number; ticket: number | null; priced: number; daily: { day: string; units: number }[] };
  operations_metrics?: {team_id:string; seller_id:string|null; brand:string; approved:number; rejected:number; observed_deposits?:number}[];
  overview?: { roster: { active: number; covered: number; incomplete: number; uncovered: number }; ticket: number | null; priced: number; daily: { day: string; units: number }[] | null };
  teams: Team[];
  sellers: Seller[];
  current_roster: Pick<Seller, 'id' | 'team_id' | 'name'>[];
  sales: Sale[];
  cantadas?: Sale[];
  totalGoals?: TotalGoalRevision[];
  confirmations?: Sale[] | null;
  externalPresentations?: { externalUndated: { team_id: string; count: number }[]; pending: Record<string, number> } | null;
  today: string;
  month: string;
  periods: { id: string; start: string; end: string }[];
  period: { id?: string; start: string; end: string; target: number | null; open: boolean; exclusions?: string[] };
};
type Result = { requestKey: string; token: string } & ({ report: Report } | { error: string });

const field = 'min-w-0 rounded border border-slate-700 bg-slate-900 px-3 py-2 text-white';
const cell = 'px-4 py-3 text-right tabular-nums';
const formatDate = (date: string) => date.split('-').reverse().join('/');
const section = 'overflow-hidden rounded-xl border border-slate-800 bg-slate-900';

export function PacingDashboard({ active, onOpenFox, onOpenCalendar }: { active: boolean; onOpenFox: () => void; onOpenCalendar: () => void }) {
  const { session, user } = useAuth();
  const [showGoals, setShowGoals] = useState(() => new URLSearchParams(window.location.search).get('vista') === 'objetivos');
  const [goalsVisited, setGoalsVisited] = useState(showGoals);
  const canSeeGoals = ['admin', 'direccion', 'supervisor', 'gerente'].includes(user?.role ?? '');
  const compactRole = user?.role === 'supervisor' || user?.role === 'gerente';
  const token = session?.access_token;
  const calendar = useOperationalCalendar();
  const { today, version, selected, periods, periodId } = calendar;
  const [managerId, setManagerId] = useState('');
  const [sellerId, setSellerId] = useState('');
  const [teamId, setTeamId] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<Result>();
  const reportPeriod = selected?.id;
  const reportMonth = selected && calendar.activePeriod?.id !== selected.id ? selected.end.slice(0, 7) : today.slice(0, 7);
  const reportStart = selected?.start;
  const reportEnd = selected?.end;
  const reportOpen = selected && periodState(selected, today) === 'open';
  const requestKey = [reportPeriod, reportStart, reportEnd, reportOpen, today, refresh, version].join('/');

  useEffect(() => {
    const reload = () => setRefresh(value => value + 1);
    window.addEventListener('naveplan:roster-updated', reload);
    window.addEventListener('naveplan:sales-updated', reload);
    return () => {
      window.removeEventListener('naveplan:roster-updated', reload);
      window.removeEventListener('naveplan:sales-updated', reload);
    };
  }, []);

  useEffect(() => {
    if (!token || !reportPeriod) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ month: reportMonth, period: reportPeriod });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    const automatic = compactRole && active;
    async function loadReport(initial = false) {
      if (running || controller.signal.aborted) return;
      clearTimeout(timer);
      try {
        if (!initial && document.visibilityState !== 'visible') return;
        running = true;
        const response = await fetch(`/api/commercial-performance?${params}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
          cache: 'no-store',
        });
        const payload = await response.json();
        if (controller.signal.aborted) return;
        const matchesPeriod = payload.period?.id === reportPeriod && payload.period.start === reportStart
          && payload.period.end === reportEnd && payload.period.open === reportOpen;
        setResult(response.ok && matchesPeriod
          ? { requestKey, token: token!, report: payload as Report }
          : { requestKey, token: token!, error: payload.message || 'No se pudo cargar el período seleccionado.' });
      } catch {
        if (!controller.signal.aborted) setResult({ requestKey, token: token!, error: 'No se pudo cargar el tablero.' });
      } finally {
        running = false;
        if (automatic && !controller.signal.aborted) timer = setTimeout(loadReport, 5 * 60_000);
      }
    }
    const onVisible = () => { if (document.visibilityState === 'visible') void loadReport(); };
    if (automatic) document.addEventListener('visibilitychange', onVisible);
    if (!compactRole || active) void loadReport(true);
    return () => {
      controller.abort();
      clearTimeout(timer);
      if (automatic) document.removeEventListener('visibilitychange', onVisible);
    };
  }, [active, compactRole, reportMonth, reportPeriod, reportStart, reportEnd, reportOpen, requestKey, token]);

  const current = token && result?.token === token && result.requestKey === requestKey ? result : undefined;
  const sourceReport = current && 'report' in current ? current.report : undefined;
  const report = sourceReport && { ...sourceReport, period: { ...sourceReport.period, exclusions: selected?.exclusions },
    teams: sourceReport.teams.map(team => ({
    ...team, target_override: effectiveTeamTotalGoal(sourceReport.totalGoals ?? [], team.id) ?? team.target_override,
  })) };
  const managers = new Map<string, string>();
  for (const team of report?.teams ?? []) {
    if (team.manager_id && team.manager) managers.set(team.manager_id, team.manager);
  }
  const selectedManager = managers.has(managerId) ? managerId : '';
  const teams = (report?.teams ?? []).filter(team => !selectedManager || team.manager_id === selectedManager);
  const selectedTeam = teams.some(team => team.id === teamId) ? teamId : '';
  const teamIds = new Set(teams.map(team => team.id));
  const sellers = new Map<string, string>();
  for (const seller of report?.sellers ?? []) {
    if (teamIds.has(seller.team_id) && (!selectedTeam || seller.team_id === selectedTeam)) {
      sellers.set(seller.id, seller.name);
    }
  }
  const selectedSeller = sellers.has(sellerId) ? sellerId : '';
  const overview = (user?.role === 'admin' || user?.role === 'direccion')
    && !selectedManager && !selectedTeam && !selectedSeller;
  const editing = showGoals && canSeeGoals;
  const viewButton = (pressed: boolean) => 'rounded-lg border px-4 py-2 text-sm font-semibold ' +
    (pressed ? 'border-blue-500 bg-blue-600 text-white' : 'border-blue-900/70 bg-slate-900 text-slate-300 hover:border-blue-600');

  return (
    <div className="space-y-5">
      {canSeeGoals && <nav aria-label="Vista comercial" className="flex flex-wrap gap-2">
        <button type="button" className={viewButton(!editing)} aria-pressed={!editing} onClick={() => setShowGoals(false)}>Resultados</button>
        <button type="button" className={viewButton(editing)} aria-pressed={editing} onClick={() => { setGoalsVisited(true); setShowGoals(true); }}>Objetivos</button>
      </nav>}
      {canSeeGoals && goalsVisited && <div hidden={!editing}>
        <CommercialGoalsPanel key={user?.id + '/' + user?.role} enabled={active && editing}
          historicalRoster={selected && periodState(selected, today) === 'closed' ? sourceReport : undefined}
          onOpenCalendar={onOpenCalendar} onSaved={() => setRefresh(value => value + 1)} />
      </div>}
      {!editing && <>
      <div className={`${section} flex flex-wrap items-end justify-between ${compactRole ? "gap-2 p-3" : "gap-4 p-4 sm:p-5"}`}>
        <div>
          <h2 className="text-lg font-semibold text-white">Resultados del período</h2>
          <p className="text-sm text-slate-400">{compactRole ? 'Cantadas registradas por fecha de la venta' : 'Ventas registradas en Operaciones, excluidas las caídas'}</p>
        </div>
        <div className="flex min-w-0 max-w-full flex-wrap items-end gap-3">
          <label className="grid min-w-0 max-w-full gap-1 text-sm text-slate-300">
            Período comercial
            <select className={field} value={periodId} disabled={calendar.loading} onChange={event => {
              const period = periods.find(item => item.id === event.target.value);
              if (period) calendar.selectOfficial(period);
              else calendar.returnToCurrent();
            }}>
              <option value="">Período vigente</option>
              {periods.map(period => (
                <option key={period.id} value={period.id}>
                  {formatDate(period.start)} al {formatDate(period.end)}
                  {periodState(period, today) === 'closed' ? ' · Cerrado' : periodState(period, today) === 'future' ? ' · Futuro' : ''}
                </option>
              ))}
            </select>
          </label>
          {managers.size > 1 && (
            <label className="grid min-w-0 max-w-full gap-1 text-sm text-slate-300">
              Gerencia
              <select className={field} value={selectedManager} onChange={event => {
                setManagerId(event.target.value);
                setTeamId('');
                setSellerId('');
              }}>
                <option value="">Todas las visibles</option>
                {[...managers].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
          )}
          {teams.length > 1 && (
            <label className="grid min-w-0 max-w-full gap-1 text-sm text-slate-300">
              Equipo
              <select className={field} value={selectedTeam} onChange={event => { setTeamId(event.target.value); setSellerId(''); }}>
                <option value="">Todos mis equipos</option>
                {teams.map(team => <option key={team.id} value={team.id}>{team.name}</option>)}
              </select>
            </label>
          )}
          {sellers.size > 0 && (
            <label className="grid min-w-0 max-w-full gap-1 text-sm text-slate-300">
              Vendedor
              <select className={field} value={selectedSeller} onChange={event => setSellerId(event.target.value)}>
                <option value="">Todos los visibles</option>
                {[...sellers].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
          )}
          <button type="button" className={field} onClick={() => { calendar.refresh(); setRefresh(value => value + 1); }}>Actualizar</button>
        </div>
      </div>
      {calendar.error && <p role="alert" className="text-red-300">{calendar.error}</p>}
      {!calendar.loading && !calendar.error && !selected && <p role="status" className="text-slate-300">
        No hay un período comercial vigente. Elegí un período para consultar su historial.
      </p>}
      {(calendar.loading || (selected && !current)) && <p role="status" className="text-slate-300">Cargando resultados…</p>}
      {current && 'error' in current && <p role="alert" className="text-red-300">{current.error}</p>}
      {report && overview && <>
        <AdministrativeOverview report={report} officialId={report.period.id} companyTarget={report.totalGoals?.find(row => row.team_id === null && row.kind === 'direction')?.value} />
        <FoxCommercialCutPanel allCrm month={report.month} currentMonth={report.today.slice(0, 7)}
          teamIds={report.teams.map(team => team.id).filter(id => id !== 'exception')}
          managerId="" sellerId="" onOpenFox={onOpenFox} />
        {report.period.id && token && user && <GoalPerformance key={report.period.id} report={report} token={token} role={user.role} />}
      </>}
      {report && user?.role !== 'supervisor' && user?.role !== 'gerente' && <LevelMetrics report={report} manager={selectedManager} team={selectedTeam} seller={selectedSeller}
        goalOverride={overview ? report.totalGoals?.find(row => row.team_id === null && row.kind === 'direction')?.value : undefined} />}
      {report && !overview && <Results foxScopeAvailable={managerId === selectedManager && teamId === selectedTeam && sellerId === selectedSeller} report={report} managerId={selectedManager} teamId={selectedTeam} sellerId={selectedSeller} onOpenFox={onOpenFox}
        expandTeams={user?.role === 'gerente'}
        goalControls={user?.role === 'supervisor' || user?.role === 'gerente'} />}
      </>}
    </div>
  );
}

function GoalPerformance({ report, token, role }: { report: Report; token: string; role: string }) {
  const [expanded, setExpanded] = useState(false);
  const [goals, setGoals] = useState<CommercialGoalsReport>();
  const period = report.period.id;
  useEffect(() => {
    if (!expanded || !period) return;
    const controller = new AbortController();
    fetch('/api/commercial-goals?period=' + encodeURIComponent(period), {
      headers: { Authorization: 'Bearer ' + token }, signal: controller.signal, cache: 'no-store',
    }).then(async response => {
      if (!response.ok || controller.signal.aborted) return;
      const data = await response.json() as CommercialGoalsReport;
      if (!controller.signal.aborted && data.periodId === period) setGoals(data);
    }).catch(() => {});
    return () => controller.abort();
  }, [period, expanded, token]);
  const stageGoals = new Map<string, CommercialGoalsReport['history'][number]>();
  for (const row of goals?.history ?? []) {
    if (row.kind === 'suggested_seller') continue;
    const key = [row.kind, row.brand, row.recipient_id].join('/');
    if (!stageGoals.has(key)) stageGoals.set(key, row);
  }
  const stages = Object.entries(COMMERCIAL_STAGES) as [CommercialStage, string][];
  return <details className={section + ' p-4'} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary className="cursor-pointer font-semibold">Seguimiento de objetivos</summary>
    {expanded && <div className="mt-4"><GoalOverview report={report} role={role} goals={goals}
      exclusions={report.period.exclusions} totalGoals={report.totalGoals} />
      {goals?.stages && stageGoals.size > 0 && <details className="mt-4 rounded-xl border border-slate-700 p-4">
        <summary className="cursor-pointer font-semibold">Avance por etapa comercial</summary>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr><th scope="col" className="text-left">Objetivo</th>{stages.map(([stage, label]) =>
              <th key={stage} scope="col" className={cell}>{label}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-800">{[...stageGoals].map(([key, row]) =>
              <tr key={key}><th scope="row" className="text-left font-normal">
                {row.kind === 'official_brand' ? row.brand : row.recipient_name + ' · ' + row.brand} · {row.value}
              </th>{stages.map(([stage]) => {
                const progress = commercialStageProgress(stage, goals.stages, row, { ...row, editable: false }, row.brand, '', '');
                return <td key={stage} className={cell}>{progress.count ?? '—'}<span className="block text-xs text-slate-400">{progress.status}</span></td>;
              })}</tr>
            )}</tbody>
          </table>
        </div>
      </details>}
    </div>}
  </details>;
}

function Results({ foxScopeAvailable, report, managerId, teamId, sellerId, onOpenFox, goalControls, expandTeams }: { expandTeams: boolean; goalControls?: boolean; foxScopeAvailable: boolean; report: Report; managerId: string; teamId: string; sellerId: string; onOpenFox: () => void }) {
  const { period, today } = report;
  const [editingSeller, setEditingSeller] = useState('');
  const [goalRefresh, refreshGoals] = useState(0);
  const [goalNotice, setGoalNotice] = useState('');
  const token = useAuth().session?.access_token;
  const [goals, setGoals] = useState<{ key: string; token: string; data: CommercialGoalsReport }>();
  const officialPeriod = report.periods.find(item => item.id === period.id);
  const goalKey = officialPeriod ? [officialPeriod.id, period.start, period.end, period.open, goalRefresh].join('/') : '';
  useEffect(() => {
    if (!goalControls || !officialPeriod || !token) return;
    const controller = new AbortController();
    fetch('/api/commercial-goals?view=seller-total&period=' + encodeURIComponent(officialPeriod.id), {
      headers: { Authorization: 'Bearer ' + token }, signal: controller.signal, cache: 'no-store',
    }).then(async response => {
      if (!response.ok) return;
      const data = await response.json() as CommercialGoalsReport;
      if (!controller.signal.aborted) {
        setGoals({ key: goalKey, token, data });
        setGoalNotice(notice => notice ? 'Meta guardada y actualizada.' : '');
      }
    }).catch(() => {});
    return () => controller.abort();
  }, [goalControls, goalKey, officialPeriod?.id, token]);
  const goalData = goals?.key === goalKey && goals.data.periodId === officialPeriod?.id && goals.token === token ? goals?.data : undefined;
  const revisions = new Map<string, CommercialGoalsReport['history'][number]>();
  for (const row of goalData?.history ?? []) {
    const key = row.team_id + '/' + row.recipient_id;
    if (row.kind === 'assigned_seller' && String(row.brand) === '__seller_total__' && !revisions.has(key)) revisions.set(key, row);
  }
  const teams = report.teams.filter(team => (!managerId || team.manager_id === managerId) && (!teamId || team.id === teamId));
  const teamIds = new Set(teams.map(team => team.id));
  const sellers = report.sellers.filter(seller => teamIds.has(seller.team_id) && (!sellerId || seller.id === sellerId));
  if (!period.open) {
    const visibleKeys = new Set(sellers.map(seller => seller.team_id + '/' + seller.id));
    for (const [key, revision] of revisions) {
      if (revision.team_id && teamIds.has(revision.team_id) && !visibleKeys.has(key) && (!sellerId || sellerId === revision.recipient_id)) {
        sellers.push({ id: revision.recipient_id, team_id: revision.team_id, name: revision.recipient_name, individual_target: null });
      }
    }
  }
  const foxTeams = (sellerId ? sellers.map(seller => seller.team_id) : teams.map(team => team.id))
    .filter(id => id !== 'exception');
  const currentRoster = report.current_roster.filter(seller => teamIds.has(seller.team_id));
  const reportSales = goalControls ? report.cantadas ?? [] : report.sales;
  const sales = reportSales.filter(sale => teamIds.has(sale.team_id) && (!sellerId || sale.seller_id === sellerId));
  const days = calculateWorkingDays(period.start, period.end, today, period.exclusions);
  const elapsed = today < period.start ? 0 : days.elapsedWorkingDays;
  const count = (entries: Sale[]) => entries.reduce((total, sale) => total + sale.count, 0);
  const configuredTarget = (value: number | null | undefined) => configuredCommercialTarget(period.open, value);
  const orderedTeams = [...teams].sort((a, b) =>
    (a.manager ?? '').localeCompare(b.manager ?? '', 'es') || a.name.localeCompare(b.name, 'es'));
  const teamRows = orderedTeams.map(team => {
    const size = sellers.filter(seller => seller.team_id === team.id).length;
    const totalGoal = effectiveTeamTotalGoal(report.totalGoals ?? [], team.id);
    const sellerTargets = goalControls && goalData && period.open && team.id !== 'exception'
      ? report.sellers.filter(seller => seller.team_id === team.id)
        .map(seller => revisions.get(team.id + '/' + seller.id)?.value)
      : [];
    const activeSellerTarget = sellerTargets.some(value => value != null) ? salesTeamTarget(sellerTargets) : null;
    const target = sellerId ? null : totalGoal ?? (goalControls ? activeSellerTarget : configuredTarget(team.target_override));
    const suggested = !sellerId && period.open && period.target !== null && size > 0 && team.id !== 'exception' && target === null
      ? calculateTeamTarget(period.target, size) : null;
    return { ...team, size, target, suggested, sales: count(sales.filter(sale => sale.team_id === team.id)) };
  });
  const target = sellerId
    ? (goalControls ? revisions.get(sellers[0]?.team_id + '/' + sellerId)?.value ?? null : configuredTarget(sellers[0]?.individual_target))
    : teamRows.length > 0 && teamRows.every(row => row.target !== null)
      ? teamRows.reduce((sum, row) => sum + (row.target ?? 0), 0) : null;
  const totalSales = count(sales);
  const pace = period.open && elapsed > 0
    ? commercialIndicators(totalSales, target, elapsed, days.totalWorkingDays)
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
  const presented = report.confirmations?.filter(row => teamIds.has(row.team_id) && (!sellerId || row.seller_id === sellerId));
  const sellerPresentations = (seller: Seller) => presented && !report.confirmations?.some(row => row.team_id === seller.team_id && row.seller_id === null)
    ? count(presented.filter(row => row.team_id === seller.team_id && row.seller_id === seller.id))
    : null;
  if (goalControls) for (const row of presented ?? []) if (!brands.has(row.brand)) brands.set(row.brand, 0);
  const unassigned = count(sales.filter(sale => sale.seller_id === null));

  return (
    <>
      <p className="text-sm text-slate-300">
        {formatDate(period.start)} al {formatDate(period.end)}
        {` · ${elapsed} de ${days.totalWorkingDays} días hábiles`}
      </p>
      {!goalControls && teams.length > 0 && <AdministrativeOverview
        report={{ ...report, overview: undefined, teams, sellers, sales }}
        scoped={{ target }}
        officialId={report.period.id} />}
      <section aria-label="Disponibilidad de fuentes" className="grid gap-2 text-sm text-slate-300 sm:grid-cols-3">
        <p className={`${section} p-3`}>Parte Diario · Cobertura de Cantadas sin confirmar</p>
        <p className={`${section} p-3`}>Presentadas · {report.confirmations ? "Confirmaciones vigentes por fecha de confirmación" : "No disponible"}</p>
        <p className={`${section} p-3`}>Scoring · Observaciones fuera del conteo de ventas</p>
      </section>
      {goalControls ? <LevelMetrics compact goalOverride={target} report={report} manager={managerId} team={teamId} seller={sellerId}
        fox={<FoxCommercialCutPanel alertsOnly month={report.month} currentMonth={today.slice(0, 7)} managerId={managerId}
          teamIds={foxScopeAvailable ? [...new Set(foxTeams)] : []} sellerId={sellerId} onOpenFox={onOpenFox} />} />
        : <FoxCommercialCutPanel month={report.month} currentMonth={today.slice(0, 7)} managerId={managerId}
          teamIds={foxScopeAvailable ? [...new Set(foxTeams)] : []} sellerId={sellerId} onOpenFox={onOpenFox} />}
      {teams.length === 0 ? <p role="status">No hay equipos comerciales en tu alcance.</p> : (
        <>

          {totalSales === 0 && <p className="text-sm text-slate-300">No hay operaciones registradas para este filtro. Los leads marcados como vendidos en Fox se muestran por separado y no se suman a Operaciones.</p>}
          {pace && <p className="text-sm text-slate-300">
            Ritmo actual: {pace.dailyPace} ventas por día hábil
            {pace.requiredDailyPace !== null && ` · Ritmo necesario: ${pace.requiredDailyPace}`}
          </p>}
          {unassigned > 0 && <p className="text-sm text-slate-300">
            {unassigned} ventas están incluidas en el total por equipo y no tienen un vendedor visible en este alcance.
          </p>}
          <section className={section} aria-labelledby="commercial-teams">
            <h3 id="commercial-teams" className="p-4 font-semibold">Equipos</h3>
            {goalNotice && <p role="status" className="px-4 text-sm text-emerald-300">{goalNotice}</p>}

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-800 text-slate-300">
                  <tr><th scope="col" className="px-4 py-3 text-left">{period.open ? 'Equipo y responsables' : 'Equipo registrado'}</th>
                    {[period.open ? 'Vendedores activos' : 'Vendedores visibles con ventas', goalControls ? 'Cantadas' : 'Ventas de Operaciones', 'Objetivo', 'Proyección'].map(label => <th key={label} scope="col" className={cell}>{label}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {teamRows.map(team => (
                    <tr key={team.id}>
                      <th scope="row" className="px-4 py-3 text-left font-medium">
                        {expandTeams ? <details className="space-y-2">
                          <summary className="cursor-pointer text-sky-200">{team.name}</summary>
                          <div className="space-y-2 text-xs text-slate-300">
                            <p>Ventas por marca</p>
                            <ul>
                              {[...new Set(sales.filter(row => row.team_id === team.id).map(row => row.brand))].sort().map(brand =>
                                <li key={brand}>{brand} · {count(sales.filter(row => row.team_id === team.id && row.brand === brand))}</li>)}
                            </ul>
                            <p>Vendedores</p>
                            <ul>
                              {sellers.filter(seller => seller.team_id === team.id).map(seller =>
                                <li key={seller.id}>{seller.name} · {salesBySeller.get(sellerKey(seller))
                                  ?? (report.sales_coverage_certified ? 0 : 'Sin dato')}
                                  {revisions.has(team.id + '/' + seller.id) && ' · Meta ' + revisions.get(team.id + '/' + seller.id)?.value}
                                  {' · Presentadas '}{sellerPresentations(seller) ?? '—'}{' · Aprobadas efectivas —'}
                                </li>)}
                            </ul>
                          </div>
                        </details> : team.name}
                        {period.open && team.supervisor && <span className="block text-xs text-slate-400">
                          {team.supervisor}{team.manager && ` · ${team.manager}`}
                        </span>}
                      </th>
                      <td className={cell}>{team.size}</td><td className={cell}>{team.sales || (goalControls && !period.open && !report.sales_coverage_certified ? "—" : 0)}</td>
                      <td className={cell}>{team.target ?? (team.suggested !== null ? `Sugerido: ${team.suggested}` : '—')}</td>
                      <td className={cell}>{period.open && elapsed > 0 && (!goalControls || team.sales > 0 || report.sales_coverage_certified)
                        ? (commercialIndicators(team.sales, team.target, elapsed, days.totalWorkingDays)?.projectedSales ?? '—') : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          {!expandTeams && currentRoster.length > 0 && (
            <section className={`${section} p-4`} aria-labelledby="commercial-current-roster">
              <h3 id="commercial-current-roster" className="font-semibold">Vendedores activos hoy</h3>
              {teams.map(team => {
                const roster = currentRoster.filter(seller => seller.team_id === team.id);
                if (!roster.length) return null;
                return <div key={team.id} className="mt-3">
                  <h4 className="text-sm font-medium text-slate-200">{team.name} · {roster.length}</h4>
                  <ul className="mt-1 grid gap-1 text-sm text-slate-300 sm:grid-cols-2 lg:grid-cols-3">
                    {roster.map(seller => <li key={seller.id}>{seller.name}</li>)}
                  </ul>
                </div>;
              })}
            </section>
          )}
          {!expandTeams && <section className={section} aria-labelledby="commercial-sellers">
            <h3 id="commercial-sellers" className="p-4 font-semibold">{period.open || (goalControls && period.start > today) ? "Vendedores activos" : goalControls ? "Vendedores con evidencia histórica" : "Vendedores con ventas atribuidas"}</h3>
            {!goalControls && period.open && sellers.length > 0 && (
              <p className="px-4 pb-3 text-sm text-slate-300">
                {report.sales_coverage_certified === true ? productivity[0] + ' sin ventas · ' : ''} {productivity[1]} con 1 venta · {productivity[2]} con 2 o más
              </p>
            )}
            {sellers.length === 0 ? <p className="px-4 pb-4 text-sm text-slate-300">Sin vendedores visibles para este período y equipo.</p> : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-800 text-slate-300">
                    <tr><th scope="col" className="px-4 py-3 text-left">Vendedor</th><th scope="col" className={cell}>{goalControls ? "Cantadas" : "Ventas de Operaciones"}</th><th scope="col" className={cell}>{goalControls ? "Meta del período" : "Meta individual"}</th>{goalControls && <><th scope="col" className={cell}>Presentadas</th><th scope="col" className={cell}>Aprobadas efectivas</th><th scope="col" className={cell}>Cumplimiento cantadas</th><th scope="col" className={cell}>Cumplimiento efectivo</th></>}</tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {sellers.map(seller => {
                      const units = salesBySeller.get(sellerKey(seller));
                      const revision = revisions.get(sellerKey(seller));
                      const target = goalControls ? revision?.value : configuredTarget(seller.individual_target);
                      const canEdit = period.open && goalData?.targets.some(item =>
                        item.kind === 'assigned_seller' && item.editable && item.recipient_id === seller.id && item.team_id === seller.team_id);
                      const measured = units ?? (period.open || report.sales_coverage_certified ? 0 : null);
                      return (
                      <tr key={sellerKey(seller)}>
                        <th scope="row" className="px-4 py-3 text-left font-medium">
                          {seller.name}
                          <span className="block text-xs text-slate-400">{teams.find(team => team.id === seller.team_id)?.name}</span>
                        </th>
                        <td className={cell}>{salesBySeller.get(sellerKey(seller)) ?? (goalControls && !period.open && !report.sales_coverage_certified ? "—" : 0)}</td>
                        <td className={cell}>
                          {editingSeller === sellerKey(seller) && canEdit && token && officialPeriod
                            ? <SellerTotalEditor key={goalKey + sellerKey(seller)} token={token} periodId={officialPeriod.id}
                                sellerId={seller.id} revision={revision?.id ?? null} value={revision?.value}
                                onClose={() => setEditingSeller('')} onSaved={() => {
                                  setEditingSeller('');
                                  setGoalNotice('Meta guardada. Actualizando el total.');
                                  refreshGoals(value => value + 1);
                                }} />
                            : <>{target ?? '—'} {goalControls && canEdit && <button type="button"
                                aria-label="Editar meta" onClick={() => setEditingSeller(sellerKey(seller))}>✎</button>}</>}
                        </td>
                        {goalControls && <>
                          <td className={cell}>{sellerPresentations(seller) ?? '—'}</td>
                          <td className={cell} title="Sin fecha efectiva de aprobación acreditada">—</td>
                          <td className={cell}>
                          {target != null && target > 0 && measured != null
                            ? <><span>{Math.round(measured / target * 100)}% · {measured} de {target}</span>
                              <progress aria-label="Avance hacia la meta" className="ml-2 w-16 accent-cyan-400"
                                max={target} value={Math.min(measured, target)} /></>
                            : '—'}
                          </td><td className={cell}>—</td></>}
                      </tr>
                    ); })}
                  </tbody>
                </table>
              </div>
            )}
          </section>}
          {brands.size > 0 && <section className={`${section} p-4`}>
            <h3 className="font-semibold">Ventas por marca</h3>
            <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-2 text-sm text-slate-300">
              {[...brands].sort(([first], [second]) => first.localeCompare(second, 'es')).map(([brand, value]) => (
                <li key={brand}>{brand} <strong className="text-white">{value || (goalControls && !report.sales_coverage_certified ? '—' : 0)}</strong>
                  {goalControls && <> · Presentadas {presented ? count(presented.filter(row => row.brand === brand)) : '—'}</>}
                </li>
              ))}
            </ul>
          </section>}
        </>
      )}
    </>
  );
}
