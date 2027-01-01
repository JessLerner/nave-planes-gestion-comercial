import { Fragment, useEffect, useState, type ReactNode } from 'react';
import {
  Activity, ArrowDownRight, Building2, CalendarDays, ChevronDown, ChevronRight, CircleAlert,
  CircleCheck, CircleX, ClipboardCheck, ClipboardList, Gauge, Link2, Link2Off, Tags, Target, TrendingUp, Users, Wallet, type LucideIcon,
} from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Cell, LabelList, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useApp } from '../../context/AppContext';
import { pacingScoring } from '../../services/scoring/pacingScoring';
import { formatOperationalDate } from '../../utils/operationalCalendar';
import type { Report } from './PacingDashboard';
import { FoxCommercialCutPanel } from './FoxCommercialCutPanel';
import { achievement, activityTicket, commercialResults, countOperations, cumulativeSales, sameBrand } from './resultsData';
import { goalDifference, sumGoals, type GoalConfiguration, type GoalTotal } from './goalConfiguration';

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
const differenceColor = (value: number | null) => value === null || value === 0 ? 'slate' : value < 0 ? 'red' : 'green';
const accent = { blue: 'text-blue-300', teal: 'text-cyan-300', green: 'text-emerald-300', red: 'text-red-300', violet: 'text-violet-300', slate: 'text-slate-300' };
const metricStyle = {
  blue: 'border-blue-500/35 from-[#173463] to-[#101d35]',
  teal: 'border-cyan-500/30 from-[#103341] to-[#101f34]',
  green: 'border-emerald-500/30 from-[#12392f] to-[#122335]',
  red: 'border-rose-500/30 from-[#39243b] to-[#191e34]',
  violet: 'border-violet-500/35 from-[#302450] to-[#151e36]',
  slate: 'border-slate-600/55 from-[#243148] to-[#141e31]',
};
const progressTone = { blue: 'bg-blue-400', teal: 'bg-cyan-400', green: 'bg-emerald-400' };
const brandColors = ['#38bdf8', '#818cf8', '#22d3ee', '#c084fc', '#60a5fa', '#2dd4bf'];
type MetricItem = { label: string; value: ReactNode; hint?: string; color?: keyof typeof accent; icon?: LucideIcon };
type ScoringCut = Awaited<ReturnType<ReturnType<typeof useApp>['readScoring']>>;

function Total({ value }: { value: GoalTotal }) {
  return <>{number(value.amount)}{value.amount !== null && !value.complete && <small className="ml-1.5 inline-block text-xs font-normal text-slate-300">Parcial</small>}</>;
}
function Difference({ value }: { value: number | null }) {
  return <span className={tone(value)}>{value !== null && value > 0 ? '+' : ''}{number(value)}</span>;
}
function Metric({ icon: Icon, label, value, hint, color = 'teal', large, children }: MetricItem & { icon: LucideIcon; large?: boolean; children?: ReactNode }) {
  const category = value === noData || value == null ? 'slate' : color;
  return <div className={'min-w-0 rounded-xl border bg-linear-to-br p-3 ' + metricStyle[category] + (large ? ' sm:p-4' : '')}>
    <dt className="flex items-start gap-2 text-xs font-semibold leading-4 text-slate-200">
      <span className={'grid shrink-0 place-items-center rounded-md bg-slate-950/50 ' + accent[category] + (large ? ' size-8' : ' size-6')}>
        <Icon size={large ? 18 : 14} aria-hidden="true" />
      </span><span className="self-center">{label}</span>
    </dt>
    <dd className={'mt-1 break-words font-bold leading-tight tracking-tight tabular-nums ' + (large ? 'text-3xl ' : 'text-xl ') + accent[category]}>{value ?? noData}</dd>
    {children && <dd className="mt-2">{children}</dd>}
    {hint && <dd className="mt-1 text-[11px] leading-4 text-slate-400">{hint}</dd>}
  </div>;
}
function Progress({ value, label, color, compact = false }: { value: number | null; label: string; color: 'blue' | 'teal'; compact?: boolean }) {
  const bar = <span className={'block overflow-hidden rounded-full bg-slate-700/65 ' + (compact ? 'h-1.5 min-w-12' : 'h-2.5')}
    role={value === null ? undefined : 'progressbar'} aria-label={label} aria-valuenow={value === null ? undefined : Math.min(100, value)}
    aria-valuetext={value === null ? undefined : percent(value)}>
    {value !== null && <span className={'block h-full rounded-full ' + progressTone[value >= 100 ? 'green' : color]}
      style={{ width: Math.min(100, value) + '%' }} />}
  </span>;
  if (!compact) return bar;
  return <span className="inline-grid min-w-[72px] gap-1 text-right">
    <span className={'font-semibold ' + (value !== null && value >= 100 ? accent.green : 'text-slate-200')}>{percent(value)}</span>
    {bar}
  </span>;
}
function ComplianceMetric({ value, label, color, hint, large = false }: { value: number | null; label: string; color: 'blue' | 'teal'; hint?: string; large?: boolean }) {
  return <Metric icon={Gauge} large={large} label={label} value={percent(value)} color={value !== null && value >= 100 ? 'green' : color} hint={hint}>
    <Progress value={value} label={label} color={color} />
  </Metric>;
}
function MetricGroup({ title, icon: Icon, items, wide = false }: { title: string; icon: LucideIcon; items: MetricItem[]; wide?: boolean }) {
  return <section className={panel}>
    <h3 className={panelHead + ' flex items-center gap-2 rounded-t-xl'}><Icon size={15} aria-hidden="true" className="text-cyan-300" />{title}</h3>
    <dl className={'grid grid-cols-2 gap-2 p-3 ' + (wide ? 'md:grid-cols-3 xl:grid-cols-5' : 'lg:grid-cols-3')}>
      {items.map(({ icon, ...item }) => <Metric key={item.label} icon={icon ?? Icon} {...item} />)}
    </dl>
  </section>;
}
function ChartPanel({ title, children, wide = false }: { title: string; children: ReactNode; wide?: boolean }) {
  return <figure className={panel}>
    <figcaption className={panelHead + ' rounded-t-xl'}>{title}</figcaption>
    <div className={`${wide ? 'h-[284px]' : 'h-64'} px-2 pb-2 pt-3 sm:px-4`} role="img" aria-label={title}>{children}</div>
  </figure>;
}
const tooltipStyle = { backgroundColor: '#0d192c', border: '1px solid #345580', borderRadius: 8, color: '#f1f5f9' };
const axis = { fill: '#c8d9ee', fontSize: 12 };
const chartLegend = { fontSize: 12, lineHeight: '22px', paddingTop: 6 };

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
  const companyDifference = goalDifference(assigned, target);
  const storedBrandRows = model.byBrand.map(row => {
    const scored = nominal('', row.brand);
    return { ...row, approved: scored?.hasRows ? scored.approved : null, rejected: scored?.hasRows ? scored.rejected : null };
  });
  const brandGoals = sumGoals(storedBrandRows.map(row => row.target));
  const brandSales = sumGoals(storedBrandRows.map(row => row.sales));
  const brandRate = achievement(comparable(brandSales), comparable(brandGoals));
  const brandChart = storedBrandRows.map(row => ({ ...row, barValue: row.achievement ?? 0, caption: percent(row.achievement) }));
  const teamSales = comparable(model.teamSalesTotal);
  const teamProposed = comparable(totalProposed);
  const teamsAgainstProposed = achievement(teamSales, teamProposed);
  const teamsAgainstAssigned = achievement(teamSales, assigned);
  const withoutTeam = report.globalCantadas?.withoutTeam;
  const unassignedHint = withoutTeam ? number(withoutTeam) + (withoutTeam === 1 ? ' cantada sin equipo comercial' : ' cantadas sin equipo comercial') : undefined;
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
    asignada: comparable(row.assigned), ventas: row.sales,
    proposedRate: row.proposedAchievement, assignedRate: row.assignedAchievement }));
  const dailyPoints = cumulativeSales(period, today, model.daily, target, assigned, coverage || !!report.globalCantadas);
  const dates = formatOperationalDate(period.start) + ' al ' + formatOperationalDate(period.end);
  const stageStatus = 'Sin coincidencia acreditada de estado y reemplazo SX';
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
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6">
        <Metric large icon={Target} label={global ? 'Meta total de empresa' : 'Metas del alcance'} color="blue"
          value={<><span className="text-blue-300">{number(target)}</span><span className="px-1 text-slate-500">/</span><span className="text-cyan-300"><Total value={totalAssigned} /></span></>}
          hint="Propuesta / suma de metas de equipos" />
        <Metric large icon={Activity} label="Ventas acumuladas" value={number(sales)} hint={future ? 'El período aún no comenzó' : unassignedHint ?? 'Cantadas de Parte Diario'} />
        <Metric large icon={TrendingUp} label="Proyección al cierre" value={number(forecast)} color="violet"
          hint={forecast !== null && target !== null ? (forecast < target ? number(target - forecast) + ' por debajo de la propuesta' : 'Propuesta alcanzable al ritmo actual') : 'Al ritmo de ventas registrado'} />
        <Metric large icon={ArrowDownRight} label="Diferencia entre metas"
          color={differenceColor(companyDifference)}
          value={<Difference value={companyDifference} />} hint="Suma de equipos menos la propuesta" />
        <ComplianceMetric large label="Cumplimiento · propuesta" value={achieved} color="blue" hint="Ventas / meta propuesta" />
        <ComplianceMetric large label="Cumplimiento · equipos" value={assignedAchievement} color="teal" hint="Ventas / suma de metas de equipos" />
      </dl>
      <div className="grid gap-3">
        <ChartPanel title="Evolución de ventas acumuladas" wide>
          <ResponsiveContainer width="100%" height="100%"><LineChart data={dailyPoints} margin={{ left: -8, right: 14 }}>
            <CartesianGrid stroke="#233653" strokeDasharray="3 4" />
            <XAxis dataKey="day" tick={axis} tickFormatter={day => formatOperationalDate(day).slice(0, 5)} minTickGap={28} />
            <YAxis tick={axis} allowDecimals={false} />
            <Tooltip contentStyle={tooltipStyle} labelFormatter={date => formatOperationalDate(String(date))} formatter={value => number(Number(value))} />
            <Legend wrapperStyle={chartLegend} />
            <Line dataKey="actual" name="Ventas acumuladas reales" stroke="#f1f5f9" strokeWidth={3} dot={{ r: 3 }} connectNulls isAnimationActive={false} />
            <Line dataKey="proposed" name="Ritmo esperado · meta propuesta" stroke="#60a5fa" strokeWidth={2} strokeDasharray="8 4" dot={false} isAnimationActive={false} />
            <Line dataKey="assigned" name="Ritmo esperado · metas de equipos" stroke="#22d3ee" strokeWidth={2} strokeDasharray="3 4" dot={false} isAnimationActive={false} />
          </LineChart></ResponsiveContainer>
        </ChartPanel>
      </div>
      <MetricGroup title="Actividad comercial" icon={ClipboardList} wide items={[
        { label: 'Operaciones presentadas', value: number(presented), icon: ClipboardCheck, hint: 'Por fecha de confirmación vigente' },
        { label: 'Scoring aprobado · nominal', value: number(booked), color: 'green', icon: CircleCheck },
        { label: 'Rechazos de Scoring · nominal', value: number(rejected), color: 'red', icon: CircleX },
        { label: 'Anuladas según Scoring', value: noData, icon: CircleAlert, hint: stageStatus },
        { label: 'Anuladas con reemplazo SX', value: noData, icon: Link2 },
        { label: 'Anuladas sin reemplazo SX identificado', value: noData, icon: Link2Off },
        { label: 'Cantadas con ficha Scoring', value: number(model.presentedUndated), hint: 'Fecha de presentación desconocida', icon: ClipboardList },
        { label: 'Ventas efectivas aprobadas', value: noData, hint: 'Fecha de aprobación pendiente de acreditar', icon: CircleCheck },
        { label: 'Vencidas reemplazables', value: noData, icon: CalendarDays },
      ]} />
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
          { label: 'Días hábiles transcurridos / totales', value: days.elapsedWorkingDays + ' / ' + days.totalWorkingDays, hint: 'Calendario operativo · ' + dates },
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
    {view === 'teams' && <>
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
        <Metric large icon={Target} label="Propuesta de equipos" value={totalProposed.amount === null ? noData : <Total value={totalProposed} />} color="blue" />
        <Metric large icon={Users} label="Meta calculada" value={totalAssigned.amount === null ? noData : <Total value={totalAssigned} />} />
        <Metric large icon={Activity} label="Ventas de equipos" value={model.teamSalesTotal.amount === null ? noData : <Total value={model.teamSalesTotal} />}
          hint={unassignedHint ? unassignedHint + ' fuera de este total' : undefined} />
        <ComplianceMetric large label="Cumplimiento · propuesta" value={teamsAgainstProposed} color="blue" />
        <ComplianceMetric large label="Cumplimiento · meta calculada" value={teamsAgainstAssigned} color="teal" />
      </dl>
      <ChartPanel title="Cumplimiento por supervisor">
        <ResponsiveContainer width="100%" height="100%"><BarChart data={teamComparisons} margin={{ left: -6, right: 12, top: 10 }}>
          <CartesianGrid stroke="#233653" vertical={false} />
          <XAxis dataKey="name" tick={axis} interval="preserveStartEnd" tickFormatter={name => name.length > 15 ? name.slice(0, 14) + '…' : name} />
          <YAxis tick={axis} domain={[0, (max: number) => Math.max(100, Math.ceil(max / 20) * 20)]} tickFormatter={value => value + '%'} />
          <Tooltip contentStyle={tooltipStyle} formatter={value => percent(Number(value))} />
          <Legend wrapperStyle={chartLegend} /><ReferenceLine y={100} stroke="#d8e6f8" strokeDasharray="5 4" />
          <Bar dataKey="proposedRate" name="Ventas / propuesta" fill="#60a5fa" radius={[3, 3, 0, 0]} isAnimationActive={false} />
          <Bar dataKey="assignedRate" name="Ventas / meta del supervisor" fill="#22d3ee" radius={[3, 3, 0, 0]} isAnimationActive={false} />
        </BarChart></ResponsiveContainer>
      </ChartPanel>
      <section className={panel} aria-label="Resultados por equipo">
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
            <td className={cell + ' font-bold'}>{number(row.sales)}</td>
            <td className={cell}><Progress compact label={'Cumplimiento de la propuesta · ' + row.name} value={row.proposedAchievement} color="blue" /></td>
            <td className={cell}><Progress compact label={'Cumplimiento de la meta calculada · ' + row.name} value={row.assignedAchievement} color="teal" /></td>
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
              <dl className="grid grid-cols-2 gap-2 lg:grid-cols-3 xl:grid-cols-6" aria-label="Metas del equipo">
                <Metric icon={Target} label="Meta propuesta" value={number(row.proposed)} color="blue" hint={row.proposed === null ? goalHint : undefined} />
                <Metric icon={Users} label="Meta calculada" value={row.assigned.amount === null ? noData : <Total value={row.assigned} />} hint={row.assigned.amount === null ? goalHint : undefined} />
                <ComplianceMetric label="Cumplimiento · propuesta" value={row.proposedAchievement} color="blue" />
                <ComplianceMetric label="Cumplimiento · meta calculada" value={row.assignedAchievement} color="teal" />
                <Metric icon={ArrowDownRight} label="Diferencia entre metas" value={<Difference value={row.difference} />} color={differenceColor(row.difference)} />
                <Metric icon={TrendingUp} label="Proyección al cierre" value={number(row.projection)} color="violet" />
              </dl>
              <MetricGroup title="Actividad del equipo" icon={Activity} wide items={[
                { label: 'Presentadas', value: number(row.presented), icon: ClipboardCheck },
                { label: 'Scoring OK · nominal', value: number(detailScore?.hasRows ? detailScore.approved : null), color: 'green', icon: CircleCheck },
                { label: 'Rechazos · nominal', value: number(detailScore?.hasRows ? detailScore.rejected : null), color: 'red', icon: CircleX },
                { label: 'Ventas efectivas aprobadas', value: noData, hint: 'Fecha de aprobación sin acreditar', icon: CircleCheck },
                { label: 'Señas registradas', value: number(deposits(row.id)), icon: Wallet },
                { label: 'Ticket promedio', value: money(activityTicket(report.cantadasBreakdown?.filter(detail => detail.team_id === row.id) ?? [])), icon: Wallet },
                { label: 'Objetivo operativo', value: number(row.operational),
                  hint: row.suggested !== null ? 'Sugerido: ' + number(row.suggested) : row.declared !== null ? 'Declarado' : row.operational !== null ? 'Referencia previa de Pacing' : undefined },
                { label: 'Ritmo actual', value: number(model.pace(row.sales, row.proposed)?.dailyPace) },
                { label: 'Ritmo necesario', value: number(period.open ? model.pace(row.sales, row.proposed)?.requiredDailyPace : null) },
                { label: 'Cantadas con ficha Scoring', value: number(report.externalPresentations ? countOperations(report.externalPresentations.externalUndated.filter(e => e.team_id === row.id)) : null), hint: 'Fecha de presentación desconocida' },
              ]} />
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
      </section>
    </>}
    {view === 'brands' && <>
      {!global && <p className="text-xs text-slate-400">Ventas y fichas de tu alcance frente a las metas oficiales de cada marca.</p>}
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Metric large icon={Target} label="Suma de objetivos oficiales" value={brandGoals.amount === null ? noData : <Total value={brandGoals} />} color="blue"
          hint={brandGoals.amount === null ? goalHint : !brandGoals.complete ? 'Hay marcas sin objetivo configurado' : undefined} />
        <Metric large icon={Activity} label="Ventas acumuladas por marca" value={brandSales.amount === null ? noData : <Total value={brandSales} />} />
        <ComplianceMetric large label="Cumplimiento de metas de marca" value={brandRate} color="teal"
          hint={brandRate === null ? 'Requiere metas completas y ventas disponibles' : 'Ventas / suma de metas oficiales'} />
        <Metric large icon={TrendingUp} label="Proyección al cierre" value={number(model.projection(comparable(brandSales)))} color="violet" />
      </dl>
      <ChartPanel title="Cumplimiento de la meta por marca">
        <ResponsiveContainer width="100%" height="100%"><BarChart data={brandChart} margin={{ left: -8, right: 12, top: 26 }}>
          <CartesianGrid stroke="#233653" vertical={false} />
          <XAxis dataKey="brand" tick={axis} /><YAxis tick={axis} tickFormatter={value => value + '%'}
            domain={[0, (max: number) => Math.max(110, Math.ceil((max + 12) / 20) * 20)]} />
          <ReferenceLine y={100} stroke="#e2e8f0" strokeDasharray="6 4" label={{ value: 'Referencia 100 %', position: 'insideTopRight', fill: '#e2e8f0', fontSize: 12 }} />
          <Tooltip contentStyle={tooltipStyle} formatter={(_value, _name, entry) =>
            [entry.payload.achievement === null ? 'No calculable' : percent(entry.payload.achievement), 'Cumplimiento']} />
          <Bar dataKey="barValue" name="Cumplimiento" radius={[5, 5, 0, 0]} maxBarSize={66}
            minPointSize={value => value === 0 ? 2 : 0} isAnimationActive={false}>
            {brandChart.map((row, i) => <Cell key={row.brand}
              fill={row.achievement === null ? 'transparent' : row.achievement >= 100 ? '#34d399' : brandColors[i % brandColors.length]} />)}
            <LabelList dataKey="caption" position="top" fill="#e2e8f0" fontSize={12} fontWeight={700} />
          </Bar>
        </BarChart></ResponsiveContainer>
      </ChartPanel>
      <p className="-mt-2 px-2 text-xs text-slate-400">0 % indica cero ventas con una meta válida. — indica cumplimiento no calculable.</p>
      <section className={panel}><h3 className={panelHead + ' rounded-t-xl'}>Detalle por marca</h3>
        <div className="overflow-x-auto"><table className="w-full min-w-[990px] text-sm [&_td]:px-2 [&_th]:px-2" aria-label="Resultados por marca">
          <thead className={tableHead}><tr><th scope="col" className={rowLabel}>Marca</th>
            {['Meta oficial', 'Ventas', 'Presentadas', 'Scoring OK¹', 'Rechazos¹', 'Anuladas¹', 'Cumplimiento', 'Proyección', 'Promedio diario', 'Ritmo necesario', 'Ticket promedio'].map(label =>
              <th className={cell} key={label} scope="col">{label}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-[#253e63]">{storedBrandRows.map(row => <tr key={row.brand} className="even:bg-slate-950/25 hover:bg-blue-950/35">
            <th className={rowLabel + ' font-bold'} scope="row">{row.brand}</th><td className={cell + ' font-semibold text-blue-300'}>{number(row.target)}</td>
            <td className={cell + ' font-bold text-cyan-200'}>{number(row.sales)}</td><td className={cell}>{number(row.presented)}</td>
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
