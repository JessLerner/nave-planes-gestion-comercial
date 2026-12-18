import { useEffect, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { COMMERCIAL_GOAL_BRANDS, type CommercialGoalsReport } from '../../utils/commercialGoals';
import { officialTarget, overviewMetrics } from '../../utils/administrativeOverview';
import { formatOperationalDate } from '../../utils/operationalCalendar';
import type { Report } from './PacingDashboard';

const panel = 'min-w-0 rounded-2xl border border-slate-800 bg-slate-900 p-5';
const number = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 2 });
const money = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });
const fmt = (n: number | null, suffix = '') => n == null ? '—' : number.format(n) + suffix;

function Metric({ label, value, hint }: { label: string; value: string; hint: string }) {
  return <div className={panel}>
    <dt className="text-sm text-slate-300">{label}</dt>
    <dd className="mt-2 break-words text-2xl font-semibold tracking-tight text-white">{value}</dd>
    <dd className="mt-1 text-xs leading-5 text-slate-400">{hint}</dd>
  </div>;
}

function useTarget(id?: string) {
  const { session } = useAuth();
  const token = session?.access_token;
  const [data, setData] = useState<ReturnType<typeof officialTarget> & { id: string; token: string }>();
  useEffect(() => {
    if (!token || !id) return;
    const controller = new AbortController();
    fetch('/api/commercial-goals?period=' + encodeURIComponent(id), {
      headers: { Authorization: 'Bearer ' + token }, signal: controller.signal, cache: 'no-store',
    }).then(async response => {
      if (!response.ok) throw new Error();
      const report: CommercialGoalsReport = await response.json();
      if (report.periodId !== id) throw new Error();
      if (!controller.signal.aborted) setData({ id, token, ...officialTarget(report.history) });
    }).catch(() => {
      if (!controller.signal.aborted) setData({ id, token, target: null, coverage: -1 });
    });
    return () => controller.abort();
  }, [token, id]);
  return data && data.id === id && data.token === token ? data : undefined;
}

export function AdministrativeOverview({ report, officialId }: { report: Report; officialId?: string }) {
  const result = useTarget(officialId);
  const target = result?.target ?? null;
  const { period, today, overview } = report;
  const roster = period.open ? report.sellers : !officialId && report.month === today.slice(0, 7) ? report.current_roster : null;
  const m = overviewMetrics(period, today, target, roster, report.sales);
  const hint = !officialId ? 'Sin período oficial' : !result ? 'Consultando objetivos…'
    : result.coverage < 0 ? 'Objetivos no disponibles'
    : result.coverage + ' de ' + COMMERCIAL_GOAL_BRANDS.length + ' marcas con meta oficial';
  const difference = m.projected != null && target ? m.projected - target : null;
  const daily = overview?.daily ?? [];
  const max = Math.max(1, ...daily.map(row => row.units));
  const span = Math.max(1, (Date.parse(period.end) - Date.parse(period.start)) / 86400000 + 1);
  return <section aria-label="Resumen de la empresa" className="space-y-4 tabular-nums">
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="rounded-2xl border border-sky-800/60 bg-gradient-to-br from-sky-950 to-slate-900 p-5 sm:p-6 lg:col-span-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium text-sky-100">Ventas acumuladas</h3>
          <span className="rounded-full bg-slate-950/50 px-3 py-1 text-xs font-medium text-sky-100">{m.status}</span>
        </div>
        <div className="my-5 flex flex-wrap items-end justify-between gap-4">
          <div><strong className="text-5xl font-semibold tracking-tight text-white">{fmt(m.total)}</strong>
            <p className="mt-2 text-sm text-slate-300">Objetivo empresa · {fmt(target)}</p></div>
          <div className="text-right"><strong className="text-3xl text-cyan-300">{fmt(m.percent, '%')}</strong>
            <p className="text-sm text-slate-300">Alcanzado</p></div>
        </div>
        {m.percent != null ? <progress className="block h-3 w-full accent-cyan-400" aria-label="Avance del objetivo" max={100} value={Math.min(100, m.percent)} />
          : <p className="border-t border-slate-700 pt-2 text-sm text-slate-300">Avance sin calcular</p>}
        <p className="mt-3 text-xs text-slate-300">{hint} · Operaciones sin caídas</p>
      </div>
      <div className={panel}>
        <h3 className="text-sm text-slate-300">{officialId ? 'Calendario operativo' : 'Mes calendario'}</h3>
        <p className="mt-4 text-3xl font-semibold text-white">{m.days.elapsedWorkingDays} de {m.days.totalWorkingDays}</p>
        <p className="text-sm text-slate-400">Días hábiles transcurridos · lunes a sábado</p>
        <progress aria-label="Días hábiles transcurridos" className="my-4 block h-2 w-full accent-sky-400" max={Math.max(1, m.days.totalWorkingDays)} value={m.days.elapsedWorkingDays} />
        <p className="text-xs text-slate-300">{formatOperationalDate(period.start)} al {formatOperationalDate(period.end)}</p>
      </div>
    </div>
    <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <Metric label="Promedio diario" value={fmt(m.average)} hint="Planes por día hábil transcurrido" />
      <Metric label="Proyección al cierre" value={fmt(m.projected)} hint={difference == null ? 'Al ritmo actual · sin comparación' : difference === 0 ? 'En línea con la meta' : fmt(Math.abs(difference)) + (difference > 0 ? ' por encima de la meta' : ' por debajo de la meta')} />
      <Metric label="Ritmo necesario" value={fmt(m.required)} hint={'Planes por día hábil · quedan ' + m.days.remainingWorkingDays} />
      <Metric label="Vendedores activos" value={fmt(m.active)} hint={m.active ? 'Padrón actual sin Supervisión' : 'Sin padrón disponible'} />
      <Metric label="Vendedores con cero planes" value={fmt(m.zero)} hint={m.zero == null ? 'Sin cruce de padrón y ventas' : 'Del padrón activo en Operaciones'} />
      <Metric label="Ticket promedio" value={overview?.ticket != null ? money.format(overview.ticket) : '—'} hint={overview?.priced ? 'Total cobrado positivo · ' + overview.priced + ' de ' + m.total + ' ventas' : 'Sin importes válidos'} />
    </dl>
    {daily.length > 1 && <figure className={panel}>
      <figcaption className="text-sm font-medium text-white">Planes por fecha de operación</figcaption>
      <svg viewBox="0 0 600 80" preserveAspectRatio="none" className="mt-4 h-24 w-full" role="img" aria-label="Ventas por día del período">
        {daily.map(row => {
          const height = row.units * 76 / max;
          const index = (Date.parse(row.day) - Date.parse(period.start)) / 86400000;
          return <rect key={row.day} x={(index + 0.15) * 600 / span} width={420 / span} y={80-height} height={height} rx="2" fill="#22d3ee">
            <title>{formatOperationalDate(row.day)} · {row.units} planes</title>
          </rect>;
        })}
      </svg>
      <div className="mt-2 flex justify-between text-xs text-slate-400"><span>{formatOperationalDate(period.start)}</span><span>Máximo diario · {max}</span><span>{formatOperationalDate(period.end)}</span></div>
    </figure>}
    <p className="text-xs leading-5 text-slate-400">— indica dato no disponible o no aplicable. Cantadas de Parte Diario sin cobertura certificada. Los leads vendidos de Fox no acreditan ventas confirmadas en Operaciones.</p>
  </section>;
}
