import { Fragment, useEffect, useState, type ReactNode } from 'react';
import {
  Activity, ArrowDownRight, Building2, CalendarDays, ChevronDown, ChevronRight,
  CircleCheck, ClipboardList, Gauge, Tags, Target, TrendingUp, Users, Wallet, type LucideIcon,
} from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useApp } from '../../context/AppContext';
import { pacingScoring } from '../../services/scoring/pacingScoring';
import { formatOperationalDate } from '../../utils/operationalCalendar';
import type { Report } from './PacingDashboard';
import { FoxCommercialCutPanel } from './FoxCommercialCutPanel';
import { achievement, activityTicket, commercialResults, countOperations, cumulativeSales, sameBrand } from './resultsData';
import { goalDifference, type GoalConfiguration, type GoalTotal } from './goalConfiguration';

const views = [
  { id: 'company', label: 'Empresa', hint: 'Actividad comercial y ritmo del período', icon: Building2 },
  { id: 'teams', label: 'Equipos', hint: 'Metas y desempeño por supervisor', icon: Users },
  { id: 'brands', label: 'Marcas', hint: 'Cumplimiento por marca comercial', icon: Tags },
] as const;
export type ResultsView = typeof views[number]['id'];
const panel = 'min-w-0 rounded-xl border border-[#253e63] bg-[#0e192c]';
const panelHead = 'border-b border-[#253e63] bg-[#12213a] px-4 py-3 text-sm font-bold text-white';
const cell = 'whitespace-nowrap px-3 py-2.5 text-right tabular-nums';
const rowLabel = 'px-4 py-2.5 text-left';
const tableHead = 'bg-[#111e34] text-xs text-slate-300';
const footer = 'bg-[#163265] font-bold text-white';
const fmt = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });
const currency = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
const noData = '—';
const number = (value: number | null | undefined) => value == null ? noData : fmt.format(value);
const percent = (value: number | null) => value === null ? noData : fmt.format(value) + ' %';
const money = (value: number | null) => value === null ? noData : currency.format(value);
const comparable = (value: GoalTotal) => value.complete ? value.amount : null;
const tone = (value: number | null) => value === null ? 'text-slate-400' : value < 0 ? 'text-red-300' : value > 0 ? 'text-emerald-300' : 'text-slate-300';
const accent = { blue: 'text-blue-300', teal: 'text-cyan-300', green: 'text-emerald-300', red: 'text-red-300', violet: 'text-violet-300', slate: 'text-slate-300' };
const achievementColor = (value: number | null) => value !== null && value >= 100 ? 'green' : 'slate';
type MetricItem = { label: string; value: ReactNode; hint?: string; color?: keyof typeof accent };
type ScoringCut = Awaited<ReturnType<ReturnType<typeof useApp>['readScoring']>>;

function Total({ value }: { value: GoalTotal }) {
  return <>{number(value.amount)}{value.amount !== null && !value.complete && <small className="ml-1.5 inline-block text-xs font-normal text-slate-300">Parcial</small>}</>;
}
function Difference({ value }: { value: number | null }) {
  return <span className={tone(value)}>{value !== null && value > 0 ? '+' : ''}{number(value)}</span>;
}
function Metric({ icon: Icon, label, value, hint, color = 'teal' }: MetricItem & { icon: LucideIcon }) {
  const missing = value === noData || value == null;
  return <div className={panel + ' flex gap-3 px-3 py-3 sm:px-4'}>
    <Icon className={'mt-0.5 shrink-0 ' + (missing ? accent.slate : accent[color])} size={18} aria-hidden="true" />
    <div className="min-w-0"><dt className="text-xs font-medium text-slate-300">{label}</dt>
      <dd className={'mt-1 break-words text-lg font-bold leading-tight tabular-nums ' + (missing ? accent.slate : accent[color])}>{value ?? noData}</dd>
      {hint && <dd className="mt-1 text-[11px] leading-4 text-slate-400">{hint}</dd>}</div>
  </div>;
}
function MetricGroup({ title, icon: Icon, items, dense = false }: { title: string; icon: LucideIcon; items: MetricItem[]; dense?: boolean }) {
  return <section className={panel}>
    <h3 className={panelHead + ' flex items-center gap-2 rounded-t-xl'}><Icon size={15} aria-hidden="true" className="text-cyan-300" />{title}</h3>
    {dense ? <dl className="divide-y divide-[#253e63] px-4 py-1">
      {items.map(({ label, value, hint, color = 'slate' }) => <div key={label} className="flex items-start justify-between gap-2 py-1.5">
        <dt className="text-xs text-slate-300">{label}{hint && <small className="ml-1 text-slate-400" title={hint}>ⓘ<span className="sr-only">{hint}</span></small>}</dt>
        <dd className={'shrink-0 text-sm font-semibold tabular-nums ' + (value === noData || value == null ? accent.slate : accent[color])}>{value ?? noData}</dd>
      </div>)}
    </dl> : <dl className="grid grid-cols-2 gap-2 p-3 lg:grid-cols-3">
      {items.map(item => <Metric key={item.label} icon={Icon} {...item} />)}
    </dl>}
  </section>;
}
function ChartPanel({ title, children, wide = false }: { title: string; children: ReactNode; wide?: boolean }) {
  return <figure className={panel + (wide ? ' xl:col-span-2' : '')}>
    <figcaption className={panelHead + ' rounded-t-xl'}>{title}</figcaption>
    <div className="h-56 px-2 pb-2 pt-3 sm:px-4" role="img" aria-label={title}>{children}</div>
  </figure>;
}
const tooltipStyle = { backgroundColor: '#0d192c', border: '1px solid #345580', borderRadius: 8, color: '#f1f5f9' };
const axis = { fill: '#a8bddc', fontSize: 11 };

export function CommercialResults({ report, goals, goalsState, role, visible, view, onView, onOpenFox, legacyStages }: {
  report: Report; goals?: GoalConfiguration; goalsState: 'loading' | 'available' | 'unavailable';
  role: string; visible: boolean; view: ResultsView; onView: (view: ResultsView) => void;
  onOpenFox: () => void; legacyStages?: ReactNode;
}) {
  const { readScoring } = useApp();
  const [expanded, setExpanded] = useState('');
  const [scoring, setScoring] = useState<{ reader: typeof readScoring; report: Report; data?: ScoringCut }>();
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    readScoring(controller.signal).then(data => {
      if (!controller.signal.aborted) setScoring({ reader: readScoring, report, data });
    }).catch(() => { if (!controller.signal.aborted) setScoring({ reader: readScoring, report }); });
    return () => controller.abort();
  }, [visible, readScoring, report]);
  const currentScoring = scoring?.reader === readScoring && scoring.report === report ? scoring : undefined;
  const cut = currentScoring?.data;
  const model = commercialResults(report, goals, role);
  const team = model.teams.find(row => row.id === expanded);
  const { global, future, coverage, sales, presented, companyGoal, totalAssigned, totalProposed, days } = model;
  const { period, today, month } = report;
  const eligible = new Set(report.teams.filter(row => row.id !== 'exception').map(row => row.id));
  const nominal = (teamId = '', brand?: string) => {
    const available = cut && !cut.unconfigured;
    if (!available) return undefined;
    const rows = brand ? cut.rows.filter(row => sameBrand(row.brand ?? '', brand)) : cut.rows;
    return pacingScoring(rows, month, teamId, role, !global && role !== 'supervisor' ? eligible : undefined);
  };
  const companyNominal = nominal();
  const scoringState = !currentScoring ? 'Consultando Scoring' : !cut ? 'Fuente no disponible'
    : cut.unconfigured ? 'Todavía no sincronizado' : cut.stale ? 'Último corte disponible, desactualizado'
    : companyNominal?.hasRows ? 'Corte nominal disponible' : 'Sin fichas en el corte para este alcance';
  const booked = companyNominal?.hasRows ? companyNominal.approved : null;
  const rejected = companyNominal?.hasRows ? companyNominal.rejected : null;
  const target = global ? companyGoal : comparable(totalProposed);
  const assigned = comparable(totalAssigned);
  const forecast = model.projection(sales);
  const periodPace = model.pace(sales, target);
  const achieved = achievement(sales, target);
  const assignedAchievement = achievement(sales, assigned);
  const storedBrandRows = model.byBrand.map(row => {
    const scored = nominal('', row.brand);
    return { ...row, approved: scored?.hasRows ? scored.approved : null, rejected: scored?.hasRows ? scored.rejected : null };
  });
  const activeSellers = new Set(report.sellers.map(row => row.id)).size;
  const countsBySeller = new Map<string, number>();
  for (const sale of report.cantadas ?? []) if (sale.seller_id) {
    countsBySeller.set(sale.seller_id, (countsBySeller.get(sale.seller_id) ?? 0) + sale.count);
  }
  const roster = new Set(report.sellers.map(row => row.id));
  const zeroPlans = period.open && coverage && roster.size ? [...roster].filter(id => !countsBySeller.get(id)).length : null;
  const onePlan = period.open && (coverage || (sales ?? 0) > 0) && roster.size
    ? [...roster].filter(id => countsBySeller.get(id) === 1).length : null;
  const lowTeamCount = coverage ? model.namedTeams.filter(row => row.sales !== null && row.sales < 10).length : null;
  const deposits = (teamId?: string) => report.operations_metrics?.filter(row => !teamId || row.team_id === teamId)
    .reduce((sum, row) => sum + (row.observed_deposits ?? 0), 0) || null;
  const operatingMetric = (key: 'approved' | 'rejected', teamId?: string) => report.operations_metrics?.filter(row => !teamId || row.team_id === teamId)
    .reduce((sum, row) => sum + Number(row[key]), 0);
  const goalHint = goalsState === 'loading' ? 'Consultando Objetivos' : goalsState === 'unavailable' ? 'Objetivos no disponibles' : 'Meta sin configurar';
  const detailScore = team ? nominal(team.id) : undefined;
  const teamComparisons = model.namedTeams.map(row => ({ name: row.name, propuesta: row.proposed,
    asignada: comparable(row.assigned), ventas: row.sales }));
  const dailyPoints = cumulativeSales(period, today, model.daily, target, assigned, coverage || !!report.globalCantadas);
  const dates = formatOperationalDate(period.start) + ' al ' + formatOperationalDate(period.end);
  const stageStatus = 'Sin coincidencia acreditada de estado y reemplazo SX';
  const goalMetrics = (proposal: number | null, sum: GoalTotal, actual: number | null) => {
    const assignedValue = comparable(sum);
    const proposedScore = achievement(actual, proposal);
    const assignedScore = achievement(actual, assignedValue);
    return [
      { label: 'Meta propuesta', value: number(proposal), color: 'blue', hint: proposal === null ? goalHint : undefined },
      { label: 'Meta calculada', value: <Total value={sum} />, color: 'teal', hint: sum.amount === null ? goalHint : undefined },
      { label: 'Cumplimiento de la propuesta', value: percent(proposedScore), color: achievementColor(proposedScore) },
      { label: 'Cumplimiento de la meta calculada', value: percent(assignedScore), color: achievementColor(assignedScore) },
      { label: 'Diferencia entre metas', value: <Difference value={goalDifference(assignedValue, proposal)} /> },
      { label: 'Proyección al cierre', value: number(model.projection(actual)), color: 'violet' },
    ] satisfies MetricItem[];
  };

  return <div className="space-y-4">
    <nav aria-label="Perspectiva de resultados" className="grid grid-cols-1 gap-3 md:grid-cols-3">
      {views.map(({ id, label, hint, icon: Icon }) => <button key={id} type="button" aria-pressed={view === id} onClick={() => onView(id)}
        className={'flex items-center gap-3 rounded-xl border p-3 text-left focus-visible:outline-2 focus-visible:outline-cyan-300 ' +
          (view === id ? 'border-cyan-300 bg-linear-to-br from-[#154a9b] to-[#17366a]' : 'border-[#294467] bg-[#14233c] hover:border-sky-500')}>
        <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-sky-500/40 bg-sky-900/35 text-cyan-200"><Icon size={22} aria-hidden="true" /></span>
        <span><strong className="block text-base text-white">{label}</strong><span className="block text-xs text-slate-200">{hint}</span></span>
      </button>)}
    </nav>
    {view === 'company' && <>
      <dl className="grid grid-cols-2 gap-2 lg:grid-cols-3 xl:grid-cols-6">
        <Metric icon={Target} label={global ? 'Meta total de empresa' : 'Metas del alcance'} color="blue"
          value={<><span className="text-blue-300">{number(target)}</span><span className="px-1 text-slate-500">/</span><span className="text-cyan-300"><Total value={totalAssigned} /></span></>}
          hint="Propuesta / suma de metas de equipos" />
        <Metric icon={Activity} label="Ventas acumuladas" value={number(sales)} hint={future ? 'El período aún no comenzó' : 'Cantadas de Parte Diario'} />
        <Metric icon={CircleCheck} label="Cumplimiento · propuesta" value={percent(achieved)} color={achievementColor(achieved)} hint="Ventas / meta propuesta" />
        <Metric icon={CircleCheck} label="Cumplimiento · equipos" value={percent(assignedAchievement)} color={achievementColor(assignedAchievement)} hint="Ventas / suma de metas de equipos" />
        <Metric icon={ArrowDownRight} label="Diferencia entre metas" value={<Difference value={goalDifference(assigned, target)} />} hint="Suma de equipos menos la propuesta" />
        <Metric icon={TrendingUp} label="Proyección al cierre" value={number(forecast)} color="violet"
          hint={forecast !== null && target !== null ? (forecast < target ? number(target - forecast) + ' por debajo de la propuesta' : 'Propuesta alcanzable al ritmo actual') : 'Al ritmo de ventas registrado'} />
      </dl>
      <div className="grid gap-3 xl:grid-cols-3">
        <ChartPanel title="Evolución de ventas acumuladas" wide>
          <ResponsiveContainer width="100%" height="100%"><LineChart data={dailyPoints} margin={{ left: -8, right: 14 }}>
            <CartesianGrid stroke="#233653" strokeDasharray="3 4" />
            <XAxis dataKey="day" tick={axis} tickFormatter={day => formatOperationalDate(day).slice(0, 5)} minTickGap={28} />
            <YAxis tick={axis} allowDecimals={false} />
            <Tooltip contentStyle={tooltipStyle} labelFormatter={date => formatOperationalDate(String(date))} formatter={value => number(Number(value))} />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Line dataKey="actual" name="Ventas registradas" stroke="#e2e8f0" strokeWidth={2.5} dot={{ r: 2 }} connectNulls isAnimationActive={false} />
            <Line dataKey="proposed" name="Ritmo de la propuesta" stroke="#60a5fa" strokeDasharray="5 4" dot={false} isAnimationActive={false} />
            <Line dataKey="assigned" name="Ritmo de metas de equipos" stroke="#22d3ee" strokeDasharray="5 4" dot={false} isAnimationActive={false} />
          </LineChart></ResponsiveContainer>
        </ChartPanel>
      <MetricGroup title="Actividad comercial" icon={ClipboardList} dense items={[
        { label: 'Operaciones presentadas', value: number(presented), hint: 'Por fecha de confirmación vigente' },
        { label: 'Scoring aprobado · nominal', value: number(booked), color: 'green' },
        { label: 'Rechazos de Scoring · nominal', value: number(rejected), color: 'red' },
        { label: 'Anuladas según Scoring', value: noData, hint: stageStatus },
        { label: 'Anuladas con reemplazo SX', value: noData },
        { label: 'Anuladas sin reemplazo SX identificado', value: noData },
        { label: 'Cantadas con ficha Scoring', value: number(model.presentedUndated), hint: 'Fecha de presentación desconocida' },
        { label: 'Ventas efectivas aprobadas', value: noData, hint: 'Fecha de aprobación pendiente de acreditar' },
        { label: 'Vencidas reemplazables', value: noData },
      ]} />
      </div>
      <div className="grid gap-3 xl:grid-cols-2">
        <ChartPanel title="Comparativa por equipos">
          <ResponsiveContainer width="100%" height="100%"><BarChart data={teamComparisons} margin={{ left: -8 }}><CartesianGrid stroke="#233653" vertical={false} />
            <XAxis dataKey="name" tick={axis} interval="preserveStartEnd" tickFormatter={name => name.length > 14 ? name.slice(0, 13) + '…' : name} />
            <YAxis tick={axis} allowDecimals={false} /><Tooltip contentStyle={tooltipStyle} /><Legend wrapperStyle={{ fontSize: 11 }} />
            <Bar dataKey="propuesta" name="Meta propuesta" fill="#60a5fa" isAnimationActive={false} /><Bar dataKey="asignada" name="Meta del supervisor" fill="#22d3ee" isAnimationActive={false} />
            <Bar dataKey="ventas" name="Ventas registradas" fill="#e2e8f0" isAnimationActive={false} />
          </BarChart></ResponsiveContainer>
        </ChartPanel>
        <ChartPanel title="Comparativa por marcas">
          <ResponsiveContainer width="100%" height="100%"><BarChart data={storedBrandRows} margin={{ left: -8 }}><CartesianGrid stroke="#233653" vertical={false} />
            <XAxis dataKey="brand" tick={axis} /><YAxis tick={axis} allowDecimals={false} /><Tooltip contentStyle={tooltipStyle} /><Legend wrapperStyle={{ fontSize: 11 }} />
            <Bar dataKey="target" name="Meta oficial" fill="#60a5fa" isAnimationActive={false} /><Bar dataKey="sales" name="Ventas registradas" fill="#e2e8f0" isAnimationActive={false} />
            <Bar dataKey="approved" name="Scoring aprobado · nominal" fill="#34d399" isAnimationActive={false} />
          </BarChart></ResponsiveContainer>
        </ChartPanel>
      </div>
      <div className="grid gap-3 xl:grid-cols-2">
        <MetricGroup title="Productividad" icon={Users} items={[
          { label: 'Vendedores activos', value: number(report.overview?.roster.active ?? (period.open || future ? activeSellers : null)),
            hint: report.overview?.roster ? report.overview.roster.covered + ' con equipo · ' + report.overview.roster.incomplete + ' incompletos · ' + report.overview.roster.uncovered + ' sin equipo' : undefined },
          { label: 'Vendedores con cero planes', value: number(zeroPlans), hint: zeroPlans === null ? 'Cobertura de ventas sin certificar' : undefined },
          { label: 'Vendedores con un plan', value: number(onePlan) },
          { label: 'Vendedores con dos o más planes', value: number(period.open && roster.size && (coverage || (sales ?? 0) > 0) ? [...roster].filter(id => (countsBySeller.get(id) ?? 0) > 1).length : null) },
          { label: 'Equipos con menos de 10 planes', value: number(lowTeamCount), color: 'red' },
        ]} />
        <MetricGroup title="Cobros y condiciones comerciales" icon={Wallet} items={[
          { label: 'Operaciones con cobro total', value: noData },
          { label: 'Operaciones con seña', value: number(deposits()), hint: 'Señas registradas en OP Cantadas' },
          { label: 'Operaciones con descuento', value: noData },
          { label: 'Ticket promedio', value: money(model.ticket), hint: model.priced ? model.priced + ' ventas con importe válido' : 'Sin importes válidos' },
        ]} />
        <MetricGroup title="Calendario y ritmo comercial" icon={CalendarDays} items={[
          { label: 'Días hábiles transcurridos / totales', value: days.elapsedWorkingDays + ' / ' + days.totalWorkingDays, hint: dates },
          { label: 'Promedio diario', value: number(periodPace?.dailyPace), hint: 'Ventas por día hábil' },
          { label: 'Ritmo necesario', value: number(period.open ? periodPace?.requiredDailyPace : null), hint: 'Ventas por día hábil restante' },
        ]} />
        <MetricGroup title="Objetivos y cumplimiento" icon={Gauge} items={[
          { label: 'Objetivos declarados por equipo', value: model.namedTeams.filter(row => row.declared !== null).length + ' de ' + model.namedTeams.length },
          { label: 'Asignación de metas', value: percent(achievement(assigned, target)), hint: 'Suma asignada / propuesta' },
          { label: 'Faltante para la meta propuesta', value: number(target !== null && sales !== null ? Math.max(0, target - sales) : null) },
          { label: 'Faltante para la meta calculada', value: number(assigned !== null && sales !== null ? Math.max(0, assigned - sales) : null) },
          { label: 'Proyección vs. propuesta', value: <Difference value={goalDifference(forecast, target)} /> },
          { label: 'Proyección vs. metas de equipos', value: <Difference value={goalDifference(forecast, assigned)} /> },
        ]} />
      </div>
      <details className={panel + ' px-4 py-3'}>
        <summary className="cursor-pointer text-sm font-semibold">Cumplimiento de ventas efectivas</summary>
        <dl className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-3">
          <Metric icon={Target} label="Meta del período" value={number(target)} color="blue" />
          <Metric icon={CircleCheck} label="Cumplimiento efectivo" value={noData} />
          <Metric icon={Gauge} label="Faltante efectivo" value={noData} />
          <Metric icon={TrendingUp} label="Proyección efectiva" value={noData} />
        </dl>
      </details>
      {legacyStages}
    </>}
    {view === 'teams' && <section className={panel} aria-label="Resultados por equipo">
      <h3 className={panelHead + ' rounded-t-xl'}>Resultados por equipo</h3>
      {model.teams.length ? <div className="overflow-x-auto"><table className="w-full min-w-[920px] text-sm">
        <thead className={tableHead}><tr><th className={rowLabel} scope="col">Equipo / Supervisor</th><th className={cell} scope="col">Propuesta</th>
          <th className={cell} scope="col">Meta del supervisor</th><th className={cell} scope="col">Ventas</th>
          <th className={cell} scope="col">Cumpl. propuesta</th><th className={cell} scope="col">Cumpl. supervisor</th>
          <th className={cell} scope="col">Proyección</th><th className={cell} scope="col">Diferencia</th></tr></thead>
        <tbody className="divide-y divide-[#253e63]">{model.teams.map(row => <Fragment key={row.id}>
          <tr className={row.id === expanded ? 'bg-blue-950/55' : 'hover:bg-blue-950/25'}>
            <th scope="row" className={rowLabel}><button type="button" aria-expanded={row.id === expanded} className="flex items-start gap-2 text-left font-semibold text-sky-100"
              onClick={() => setExpanded(row.id === expanded ? '' : row.id)}>
              {row.id === expanded ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
              <span>{row.name}{row.supervisor && row.supervisor !== row.name && <small className="block font-normal text-slate-400">{row.supervisor}</small>}
              {row.manager && <small className="block font-normal text-slate-400">{row.manager}</small>}</span>
            </button></th>
            <td className={cell + ' text-blue-300'}>{number(row.proposed)}</td><td className={cell + ' text-cyan-300'}><Total value={row.assigned} /></td>
            <td className={cell}>{number(row.sales)}</td><td className={cell}>{percent(row.proposedAchievement)}</td><td className={cell}>{percent(row.assignedAchievement)}</td>
            <td className={cell + ' text-violet-300'}>{number(row.projection)}</td><td className={cell}><Difference value={row.difference} /></td>
          </tr>
          {row.id === expanded && <tr><td colSpan={8} className="space-y-3 bg-[#0a1425] p-3 sm:p-4">
            {row.unassigned > 0 && <p className="text-xs text-slate-400">{row.unassigned} ventas del equipo sin vendedor visible.</p>}
            <div className="overflow-x-auto rounded-lg border border-[#253e63]">
              <table aria-label="Vendedores del equipo" className="w-full text-sm"><thead className={tableHead}><tr>
                <th className={rowLabel} scope="col">Vendedor ({row.sellers.length})</th>
                {['Meta individual', 'Ventas', 'Presentadas', 'Cumplimiento', 'Proyección', 'Aprobadas efectivas', 'Cumpl. efectivo'].map(label => <th key={label} className={cell} scope="col">{label}</th>)}
              </tr></thead><tbody className="divide-y divide-[#253e63]">
                {row.sellers.map(s => <tr key={s.id}><th scope="row" className={rowLabel}>{s.name}</th>
                  <td className={cell + ' text-cyan-300'}>{number(s.target)}</td><td className={cell}>{number(s.sales)}</td>
                  <td className={cell}>{number(s.presented)}</td><td className={cell}>{percent(s.achievement)}</td>
                  <td className={cell + ' text-violet-300'}>{number(s.projection)}</td><td className={cell}>{noData}</td><td className={cell}>{noData}</td>
                </tr>)}
                {!row.sellers.length && <tr><td colSpan={8} className={rowLabel}>Sin vendedores visibles para este equipo y período.</td></tr>}
              </tbody></table>
            </div>
            <div className="grid gap-3 xl:grid-cols-2">
              <MetricGroup title="Actividad del equipo" icon={Activity} dense items={[
                { label: 'Presentadas', value: number(row.presented) },
                { label: 'Scoring OK · nominal', value: number(detailScore?.hasRows ? detailScore.approved : null), color: 'green' },
                { label: 'Rechazos · nominal', value: number(detailScore?.hasRows ? detailScore.rejected : null), color: 'red' },
                { label: 'Ventas efectivas aprobadas', value: noData, hint: 'Fecha de aprobación sin acreditar' },
                { label: 'Señas registradas', value: number(deposits(row.id)) },
                { label: 'Ticket promedio', value: money(activityTicket(report.cantadasBreakdown?.filter(detail => detail.team_id === row.id) ?? [])) },
                { label: 'Objetivo operativo', value: number(row.operational),
                  hint: row.suggested !== null ? 'Sugerido: ' + number(row.suggested) : row.declared !== null ? 'Declarado' : row.operational !== null ? 'Referencia previa de Pacing' : undefined },
                { label: 'Ritmo actual', value: number(model.pace(row.sales, row.proposed)?.dailyPace) },
                { label: 'Ritmo necesario', value: number(period.open ? model.pace(row.sales, row.proposed)?.requiredDailyPace : null) },
                { label: 'Cantadas con ficha Scoring', value: number(report.externalPresentations ? countOperations(report.externalPresentations.externalUndated.filter(e => e.team_id === row.id)) : null), hint: 'Fecha de presentación desconocida' },
              ]} />
              <MetricGroup title="Metas del equipo" icon={Target} dense items={goalMetrics(row.proposed, row.assigned, row.sales)} />
            </div>
            <details className={panel + ' px-4 py-3'}><summary className="cursor-pointer text-sm font-semibold">Actividad por marca del equipo</summary>
              <ul className="mt-2 grid gap-1 text-xs sm:grid-cols-2 lg:grid-cols-3">{storedBrandRows.map(({ brand }) => <li key={brand}>
                {brand} · {number(report.cantadas && (period.open || coverage || row.sales !== null)
                  ? countOperations(report.cantadas.filter(sale => sale.team_id === row.id && sameBrand(sale.brand, brand))) : null)} cantadas
                {' · '}{number(report.confirmations && !future ? countOperations(report.confirmations.filter(e => e.team_id === row.id && sameBrand(e.brand, brand))) : null)} presentadas
              </li>)}</ul>
            </details>
          </td></tr>}
        </Fragment>)}</tbody>
        <tfoot className={footer}><tr><th className={rowLabel} scope="row">Total de equipos</th>
          <td className={cell}><Total value={totalProposed} /></td><td className={cell}><Total value={totalAssigned} /></td>
          <td className={cell}><Total value={model.teamSalesTotal} /></td>
          <td className={cell}>{percent(achievement(comparable(model.teamSalesTotal), comparable(totalProposed)))}</td>
          <td className={cell}>{percent(achievement(comparable(model.teamSalesTotal), assigned))}</td>
          <td className={cell}>{number(model.projection(comparable(model.teamSalesTotal)))}</td>
          <td className={cell}><Difference value={goalDifference(assigned, comparable(totalProposed))} /></td></tr></tfoot>
      </table></div> : <p className="p-4 text-sm text-slate-400">No hay equipos comerciales visibles en este período.</p>}
    </section>}
    {view === 'brands' && <>
      {!global && <p className="text-xs text-slate-400">Ventas y fichas de tu alcance frente a las metas oficiales de cada marca.</p>}
      <ChartPanel title="Cumplimiento de la meta por marca">
        <ResponsiveContainer width="100%" height="100%"><BarChart data={storedBrandRows} margin={{ left: -8 }}><CartesianGrid stroke="#233653" vertical={false} />
          <XAxis dataKey="brand" tick={axis} /><YAxis tick={axis} tickFormatter={value => value + '%'} />
          <Tooltip contentStyle={tooltipStyle} formatter={value => percent(Number(value))} />
          <Bar dataKey="achievement" name="Ventas / meta de marca" fill="#22d3ee" isAnimationActive={false} />
        </BarChart></ResponsiveContainer>
      </ChartPanel>
      <section className={panel}><h3 className={panelHead + ' rounded-t-xl'}>Detalle por marca</h3>
        <div className="overflow-x-auto"><table className="w-full min-w-[990px] text-sm [&_td]:px-2 [&_th]:px-2" aria-label="Resultados por marca">
          <thead className={tableHead}><tr><th scope="col" className={rowLabel}>Marca</th>
            {['Meta oficial', 'Ventas', 'Presentadas', 'Scoring OK¹', 'Rechazos¹', 'Anuladas¹', 'Cumplimiento', 'Proyección', 'Promedio diario', 'Ritmo necesario', 'Ticket promedio'].map(label =>
              <th className={cell} key={label} scope="col">{label}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-[#253e63]">{storedBrandRows.map(row => <tr key={row.brand}>
            <th className={rowLabel} scope="row">{row.brand}</th><td className={cell + ' text-blue-300'}>{number(row.target)}</td>
            <td className={cell}>{number(row.sales)}</td><td className={cell}>{number(row.presented)}</td>
            <td className={cell}>{number(row.approved)}</td><td className={cell + (row.rejected ? ' text-red-300' : '')}>{number(row.rejected)}</td>
            <td className={cell}>{noData}</td><td className={cell}>{percent(row.achievement)}</td>
            <td className={cell + ' text-violet-300'}>{number(row.projection)}</td><td className={cell}>{number(row.average)}</td>
            <td className={cell}>{number(row.required)}</td><td className={cell}>{money(row.ticket)}</td>
          </tr>)}</tbody>
        </table></div>
        <p className="px-4 py-3 text-xs text-slate-400">¹ Fichas de Scoring del mes nominal {month} · {scoringState}. Anulaciones netas requieren cruce de SX acreditado.</p>
      </section>
    </>}
    <details className={panel + ' px-4 py-3'}>
      <summary className="cursor-pointer text-sm font-semibold">Fuentes y cobertura</summary>
      <ul className="mt-3 space-y-1 text-xs text-slate-400">
        <li>Parte Diario · {coverage ? 'Cobertura certificada' : 'Cobertura sin certificar'}.
          {report.globalCantadas && ' Ventas sin equipo comercial registrado: ' + report.globalCantadas.withoutTeam + '.'}</li>
        <li>Presentaciones · {report.confirmations ? 'Confirmaciones vigentes por fecha efectiva' : 'Fuente no disponible para este alcance'}.</li>
        <li>Scoring · mes nominal {month} · {scoringState}.
          {cut?.refreshedAt && <> Último corte <time dateTime={cut.refreshedAt}>{new Date(cut.refreshedAt).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' })}</time>.</>}</li>
        {!!companyNominal?.duplicates && <li>{companyNominal.duplicates} fichas adicionales con marca y SX repetidos, según el total nominal del visor.</li>}
        {!!companyNominal?.issues.length && <li>{companyNominal.issues.length} observaciones de vínculo, marca, SX o estado pendientes.</li>}
        <li>Estados registrados en Operaciones · {number(operatingMetric('approved', view === 'teams' ? team?.id : undefined))} aprobados · {number(operatingMetric('rejected', view === 'teams' ? team?.id : undefined))} rechazados.</li>
        <li>Operaciones registradas sin caídas · {number(future ? null : countOperations(report.sales.filter(row => view !== 'teams' || !team || row.team_id === team.id)))}.</li>
        <li>— indica información sin confirmar, pendiente de sincronización o no calculable según la fuente y el período.</li>
      </ul>
    </details>
    <div hidden={view === 'brands'}><FoxCommercialCutPanel
      allCrm={global && (view !== 'teams' || !team)} alertsOnly={!global}
      month={month} currentMonth={today.slice(0, 7)} managerId="" sellerId=""
      teamIds={view === 'teams' && team ? (team.id === 'exception' ? [] : [team.id]) : [...eligible]}
      onOpenFox={onOpenFox} /></div>
  </div>;
}
