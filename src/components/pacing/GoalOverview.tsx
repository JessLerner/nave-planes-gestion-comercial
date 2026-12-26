import type { TotalGoalRevision } from './TotalGoalControls';
import { calculateWorkingDays } from '../../utils/businessLogic';
import { COMMERCIAL_GOAL_BRANDS, type CommercialGoalsReport } from '../../utils/commercialGoals';
import type { Report } from './PacingDashboard';

type Metric = { label: string; goal: number | null; observed: number };
const format = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });
const show = (n: number | null) => n === null ? '—' : format.format(n);
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const states = {
  achieved: ['Alcanzado', 'text-emerald-300', 'bg-emerald-400'],
  risk: ['En riesgo', 'text-amber-200', 'bg-amber-400'],
  low: ['Bajo ritmo', 'text-rose-300', 'bg-rose-400'],
  pace: ['En ritmo', 'text-sky-300', 'bg-sky-400'],
  missing: ['Sin cobertura certificada', 'text-slate-300', 'bg-slate-400'],
  unconfigured: ['Meta sin configurar', 'text-slate-300', 'bg-slate-400'],
};

export function GoalOverview({ report, goals, role, exclusions, totalGoals = [] }: {
  report: Report; goals?: CommercialGoalsReport; role: string; exclusions?: string[]; totalGoals?: TotalGoalRevision[];
}) {
  const global = role === 'admin' || role === 'direccion';
  const supervisor = role === 'supervisor';
  const teams = report.teams.filter(team => team.id !== 'exception');
  const stored = (team: string | null, kind: TotalGoalRevision['kind']) =>
    totalGoals.find(row => row.team_id === team && row.kind === kind)?.value;
  const effectiveTeamGoal = (team: (typeof teams)[number]) => {
    const latest = totalGoals.filter(row => row.team_id === team.id && (row.kind === 'manager' || row.kind === 'approval'))
      .reduce<TotalGoalRevision | undefined>((current, row) => !current || BigInt(row.id) > BigInt(current.id) ? row : current, undefined);
    return stored(team.id, 'direction') ?? latest?.value ?? team.target_override;
  };
  const teamGoal = (ids: string[]) => {
    const values = teams.filter(team => ids.includes(team.id)).map(effectiveTeamGoal);
    return values.length && values.every(value => value !== null) ? sum(values.map(value => value!)) : null;
  };
  const certified = report.sales_coverage_certified === true;
  const days = calculateWorkingDays(report.period.start, report.period.end, report.today, exclusions);
  const teamSales = (ids: string[]) => sum(report.sales.filter(row => ids.includes(row.team_id)).map(row => row.count));
  const teamIds = teams.map(team => team.id);
  const groups = new Map<string, { label: string; ids: string[] }>();
  for (const team of teams) {
    const key = team.manager_id ?? '';
    const group = groups.get(key) ?? { label: team.manager ?? 'Sin gerencia asignada', ids: [] };
    group.ids.push(team.id);
    groups.set(key, group);
  }

  const rows: Metric[] = global ? [...groups.values()].map(group => ({
    label: group.label, goal: teamGoal(group.ids), observed: teamSales(group.ids),
  })) : supervisor ? report.sellers.filter(seller => teamIds.includes(seller.team_id)).map(seller => ({
    label: seller.name, goal: seller.individual_target,
    observed: sum(report.sales.filter(row => row.seller_id === seller.id && row.team_id === seller.team_id).map(row => row.count)),
  })) : teams.map(team => ({
    label: [team.name, team.supervisor].filter(Boolean).join(' · '),
    goal: effectiveTeamGoal(team), observed: teamSales([team.id]),
  }));

  const brandKey = (brand: string) => brand.normalize('NFD').replace(/[\u0300-\u036f\s]/g, '').toLowerCase();
  const canonicalBrand = (brand: string) => COMMERCIAL_GOAL_BRANDS.find(item => brandKey(item) === brandKey(brand)) ?? brand;
  const brands = new Set<string>([...COMMERCIAL_GOAL_BRANDS, ...report.sales.map(row => canonicalBrand(row.brand))]);
  const brandRows = [...brands].sort().map(brand => {
    const revisions = goals?.history.filter(row => canonicalBrand(row.brand) === brand && (global ? row.kind === 'official_brand'
      : row.kind === 'ideal_team' && teamIds.includes(row.recipient_id))) ?? [];
    const byRecipient = new Map<string, (typeof revisions)[number]>();
    for (const row of revisions) {
      const old = byRecipient.get(row.recipient_id);
      if (!old || BigInt(row.id) > BigInt(old.id)) byRecipient.set(row.recipient_id, row);
    }
    const values = [...byRecipient.values()];
    return { label: brand, goal: (global ? values.length === 1 : teamIds.length && values.length === teamIds.length)
      ? sum(values.map(row => row.value)) : null,
      observed: sum(report.sales.filter(row => canonicalBrand(row.brand) === brand && teamIds.includes(row.team_id)).map(row => row.count)) };
  });

  function metrics(row: Metric) {
    const actual = certified ? row.observed : null;
    const pct = actual !== null && row.goal !== null && row.goal > 0 ? actual * 100 / row.goal : null;
    const projection = actual !== null && report.period.open && days.elapsedWorkingDays > 0
      ? Math.round(actual * days.totalWorkingDays / days.elapsedWorkingDays) : null;
    const gap = row.goal !== null && actual !== null ? Math.max(row.goal - actual, 0) : null;
    const state = !certified ? states.missing : row.goal === null ? states.unconfigured
      : gap === 0 ? states.achieved : projection !== null && projection >= row.goal ? states.pace
      : projection !== null && projection >= row.goal * 0.85 ? states.risk : states.low;
    return { actual, pct, projection, gap, state };
  }
  const main = { label: '', goal: (global ? stored(null, 'direction') : undefined) ?? teamGoal(teamIds), observed: teamSales(teamIds) };
  const m = metrics(main);
  const section = 'rounded-2xl border border-slate-700 bg-slate-900 p-5';
  function bars(items: Metric[]) {
    return items.length ? <ul className="divide-y divide-slate-700">{items.map((item, i) => {
      const v = metrics(item);
      return <li key={i} className="grid gap-2 py-4 md:grid-cols-3">
        <div><strong>{item.label}</strong><p className="text-sm text-slate-300">Meta {show(item.goal)} · Confirmadas {show(v.actual)}</p></div>
        <div><div className="h-2 rounded-full bg-slate-700"><div className={'h-full rounded-full ' + v.state[2]} style={{width: Math.min(100, v.pct ?? 0) + '%'}} /></div>
          <p className="mt-1 text-xs text-slate-300">{v.pct === null ? '—' : show(v.pct) + '%'} · Faltante {show(v.gap)} · Proyección {show(v.projection)}</p></div>
        <div className={'text-sm font-semibold ' + v.state[1]}>{v.state[0]}{item.goal === null && !certified ? ' · Meta sin configurar' : ''}</div>
      </li>;
    })}</ul> : <p className="text-sm text-slate-300">Sin información para este período y alcance.</p>;
  }

  return <div className="space-y-4" aria-label="Resumen de objetivos">
    <div className="rounded-2xl border border-blue-700 bg-gradient-to-br from-blue-950 to-slate-900 p-5 sm:p-7">
      <h3 className="text-2xl font-bold">{global ? 'Objetivo comercial de la empresa' : supervisor ? 'Objetivo del equipo' : 'Objetivo de gerencia'}</h3>
      <p className={'mt-2 font-semibold ' + m.state[1]}>{m.state[0]}{main.goal === null && !certified ? ' · Meta sin configurar' : ''}</p>
      <dl className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {([['Meta declarada', show(main.goal)], ['Ventas confirmadas', show(m.actual)],
          ['Avance', m.pct === null ? '—' : show(m.pct) + '%'], ['Faltante', show(m.gap)],
          ['Proyección', show(m.projection)], ['Días hábiles', days.elapsedWorkingDays + ' / ' + days.totalWorkingDays]] as const)
          .map(([label,value]) => <div key={label} className="rounded-xl border border-blue-900 bg-slate-950/40 p-4">
            <dt className="text-sm text-slate-300">{label}</dt><dd className="text-2xl font-semibold">{value}</dd>
          </div>)}
      </dl>
      {m.pct !== null && <progress aria-label="Avance de objetivos" max={100} value={Math.min(100,m.pct)} className="mt-4 w-full accent-sky-400" />}
      {!certified && main.observed > 0 && <p className="mt-3 text-sm text-slate-300">Operaciones registradas en el alcance · {main.observed}</p>}
    </div>
    <div className={section}><h4 className="text-lg font-semibold">{global ? 'Gerencias' : supervisor ? 'Vendedores del equipo' : 'Equipos y brecha por supervisor'}</h4>
      {bars(rows)}{supervisor && <p className="mt-2 text-xs text-slate-300">El total del equipo incluye una vez cada operación elegible de Supervisión.</p>}</div>
    <div className={section}><h4 className="text-lg font-semibold">Objetivos por marca</h4>{bars(brandRows)}</div>
  </div>;
}
