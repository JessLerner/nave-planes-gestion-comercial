import { COMMERCIAL_STAGES, commercialStageProgress, type CommercialGoalsReport, type CommercialStage } from '../../utils/commercialGoals';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { CommercialGoalsPanel } from './CommercialGoalsPanel';
import type { ResultsView } from './CommercialResults';
import type { ActivityRow } from './resultsData';
import type { GoalConfiguration } from './goalConfiguration';
import { effectiveTeamTotalGoal, type TotalGoalRevision } from './TotalGoalControls';
import { useOperationalCalendar } from '../../context/OperationalCalendarContext';
import { periodState } from '../../utils/operationalCalendar';

const CommercialResults = lazy(() => import('./CommercialResults').then(module => ({ default: module.CommercialResults })));

type Team = { id: string; name: string; supervisor: string | null; manager: string | null; manager_id: string | null; target_override: number | null };
type Seller = { id: string; team_id: string; name: string; individual_target: number | null };
type Sale = { team_id: string; seller_id: string | null; brand: string; count: number };
export type Report = {
  sales_coverage_certified?: boolean;
  globalCantadas?: { total: number; withoutTeam: number; ticket: number | null; priced: number; daily: { day: string; units: number }[]; breakdown?: ActivityRow[] };
  operations_metrics?: {team_id:string; seller_id:string|null; brand:string; approved:number; rejected:number; observed_deposits?:number}[];
  overview?: { roster: { active: number; covered: number; incomplete: number; uncovered: number }; ticket: number | null; priced: number; daily: { day: string; units: number }[] | null };
  teams: Team[];
  sellers: Seller[];
  current_roster: Pick<Seller, 'id' | 'team_id' | 'name'>[];
  sales: Sale[];
  cantadas?: Sale[];
  cantadasBreakdown?: ActivityRow[];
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
  const report = useMemo(() => sourceReport && {
    ...sourceReport,
    period: { ...sourceReport.period, exclusions: selected?.exclusions },
    teams: sourceReport.teams.map(team => ({
      ...team, target_override: effectiveTeamTotalGoal(sourceReport.totalGoals ?? [], team.id) ?? team.target_override,
    })),
  }, [sourceReport, selected?.exclusions]);
  const editing = showGoals && canSeeGoals;
  const [resultsView, setResultsView] = useState<ResultsView>(() => compactRole ? 'teams' : 'company');
  const [goalResult, setGoalResult] = useState<{ key: string; token: string; data?: GoalConfiguration }>();
  useEffect(() => {
    if (editing || !active || !canSeeGoals || !token || !reportPeriod || !sourceReport) return;
    const controller = new AbortController();
    fetch('/api/commercial-goals?view=configuration&period=' + encodeURIComponent(reportPeriod), {
      headers: { Authorization: 'Bearer ' + token }, signal: controller.signal, cache: 'no-store',
    }).then(async response => {
      if (!response.ok) throw new Error('Objetivos no disponibles');
      const data = await response.json() as GoalConfiguration;
      if (!controller.signal.aborted && data.periodId === reportPeriod) setGoalResult({ key: requestKey, token, data });
    }).catch(() => {
      if (!controller.signal.aborted) setGoalResult({ key: requestKey, token });
    });
    return () => controller.abort();
  }, [editing, active, canSeeGoals, token, reportPeriod, requestKey, sourceReport]);
  const currentGoals = goalResult?.token === token && goalResult?.key === requestKey ? goalResult : undefined;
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
          <p className="text-sm text-slate-400">Cantadas de Parte Diario por fecha de la operación</p>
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
          <button type="button" className={field} onClick={() => { calendar.refresh(); setRefresh(value => value + 1); }}>Actualizar</button>
        </div>
      </div>
      {calendar.error && <p role="alert" className="text-red-300">{calendar.error}</p>}
      {!calendar.loading && !calendar.error && !selected && <p role="status" className="text-slate-300">
        No hay un período comercial vigente. Elegí un período para consultar su historial.
      </p>}
      {(calendar.loading || (selected && !current)) && <p role="status" className="text-slate-300">Cargando resultados…</p>}
      {current && 'error' in current && <p role="alert" className="text-red-300">{current.error}</p>}
      {report && <Suspense fallback={<p role="status">Cargando resultados…</p>}><CommercialResults key={report.period.id} report={report} goals={currentGoals?.data}
        goalsState={currentGoals?.data ? 'available' : currentGoals || !canSeeGoals ? 'unavailable' : 'loading'}
        visible={active} role={user?.role ?? ''} view={resultsView} onView={setResultsView} onOpenFox={onOpenFox}
        legacyStages={token && ['admin','direccion'].includes(user?.role ?? '') && <GoalPerformance report={report} token={token} />} /></Suspense>}
      </>}
    </div>
  );
}

function GoalPerformance({ report, token }: { report: Report; token: string }) {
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
    <summary className="cursor-pointer font-semibold">Historial de cumplimiento por etapa</summary>
    {expanded && <div className="mt-4">
      {(!goals?.stages || !stageGoals.size) && <p className="text-sm text-slate-400">Sin certificaciones por objetivo disponibles.</p>}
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
