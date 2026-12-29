import { sellersWithZeroPlans } from '../../utils/administrativeOverview';
import { calculateWorkingDays } from '../../utils/businessLogic';
import type { Report } from './PacingDashboard';

export function LevelMetrics({ report, manager, team, seller, compact = false, fox, goalOverride }: {
  report: Report; manager: string; team: string; seller: string; compact?: boolean; fox?: React.ReactNode; goalOverride?: number | null;
}) {
  const teams = report.teams.filter(t => (!manager || t.manager_id === manager) && (!team || t.id === team));
  const ids = new Set(teams.map(t => t.id));
  const visible = (row: { team_id: string; seller_id: string | null }) =>
    ids.has(row.team_id) && (!seller || row.seller_id === seller);
  const sales = report.sales.filter(visible);
  const operations = report.operations_metrics?.filter(visible);
  const byBrand = new Map<string, { sales: number; approved: number }>();
  const bySeller = new Map<string, number>();
  const byTeam = new Map<string, number>();
  for (const row of sales) {
    const brand = byBrand.get(row.brand) ?? { sales: 0, approved: 0 };
    brand.sales += row.count;
    byBrand.set(row.brand, brand);
    byTeam.set(row.team_id, (byTeam.get(row.team_id) ?? 0) + row.count);
    if (row.seller_id) bySeller.set(row.seller_id, (bySeller.get(row.seller_id) ?? 0) + row.count);
  }
  for (const row of operations ?? []) {
    const brand = byBrand.get(row.brand) ?? { sales: 0, approved: 0 };
    brand.approved += Number(row.approved);
    byBrand.set(row.brand, brand);
  }
  const total = sales.reduce((sum, row) => sum + row.count, 0);
  const declared = teams.filter(t => t.id !== 'exception' && t.target_override != null);
  const roster = new Set((report.period.open ? report.sellers : report.current_roster)
    .filter(s => ids.has(s.team_id) && (!seller || s.id === seller)).map(s => s.id));
  const goal = compact ? goalOverride : seller ? report.sellers.find(s => s.id === seller)?.individual_target
    : declared.length ? declared.reduce((sum, t) => sum + (t.target_override ?? 0), 0) : null;
  const days = calculateWorkingDays(report.period.start, report.period.end, report.today);
  const sum = (key: 'approved' | 'rejected') =>
    operations?.reduce((n, row) => n + Number(row[key]), 0);
  const format = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 });
  const completeRoster = report.period.open && roster.size > 0
    && (compact || report.sales_coverage_certified === true);
  const zeroPlans = sellersWithZeroPlans(completeRoster, roster, sales);
  const onePlan = roster.size && (completeRoster || total > 0)
    ? [...roster].filter(id => bySeller.get(id) === 1).length : null;
  const riskColor = (value: number | null) => {
    if (!completeRoster || value == null) return undefined;
    const severity = Math.min(1, value / roster.size * 2);
    return { color: `color-mix(in srgb, #f87171 ${severity * 100}%, white)` };
  };
  const cards = [
    [seller ? 'Objetivo individual' : 'Objetivos declarados por equipo', goal],
    ['Cumplimiento', goal && (total > 0 || report.sales_coverage_certified) ? format.format(100 * total / goal) + '% · ' + total + ' de ' + goal : null],
    ['Proyectado', report.period.open && total && days.elapsedWorkingDays ? Math.round(total * days.totalWorkingDays / days.elapsedWorkingDays) : null],
    ['Días hábiles transcurridos / totales', days.elapsedWorkingDays + ' / ' + days.totalWorkingDays],
    ['Vendedores con 0 planes', zeroPlans],
    ['Vendedores con 1 plan registrado', onePlan],
    ['Equipos con menos de 10 planes registrados', !seller && report.sales_coverage_certified === true ? teams.filter(t => t.id !== 'exception' && (byTeam.get(t.id) ?? 0) < 10).length : null],
    ['Operaciones con cobro total', null], ['Operaciones con seña', null], ['Operaciones con descuento', null],
    ['Scoring aprobado', sum('approved')], ['Operaciones en rechazo de scoring', sum('rejected')],
    ['Anuladas según Scoring', null],
    ['Anuladas con reemplazo SX', null],
    ['Anuladas sin reemplazo SX identificado', null],
  ] as const;
  const results = [
    ['Ventas', total || (report.sales_coverage_certified ? 0 : null)],
    ['Meta y cumplimiento', goal == null ? null : goal > 0 && (total > 0 || report.sales_coverage_certified)
      ? `${goal} · ${format.format(100 * total / goal)}%` : goal],
    cards[2],
    ['Presentadas', report.confirmations?.filter(visible).reduce((sum, row) => sum + row.count, 0)],
    ['Scoring OK', null],
    ['Rechazos', null],
  ] as const;
  const alerts = [
    ['Vendedores con 0 o 1 plan', compact && zeroPlans != null && onePlan != null
      ? `${zeroPlans} sin planes · ${onePlan} con un plan` : null],
    ['Con seña registrada', operations?.reduce((count, row) => count + (row.observed_deposits ?? 0), 0) || null],
    ['Anuladas', null],
    ['Vencidas reemplazables', null],
  ] as const;
  const compactCards = (items: readonly (readonly [string, string | number | null | undefined])[]) =>
    <dl className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
      {items.map(([label, value]) => <div key={label} className="rounded-xl border border-sky-800/70 bg-gradient-to-br from-sky-950 to-slate-900 p-3">
        <dt className="text-sm text-slate-300">{label}</dt>
        <dd className="mt-2 font-semibold tabular-nums"
          style={label === 'Vendedores con 0 o 1 plan' && zeroPlans != null && onePlan != null ? riskColor(zeroPlans + onePlan) : undefined}>
          {value ?? 'No disponible'}
        </dd>
      </div>)}
    </dl>;
  if (compact) return <>
    <section aria-label="Resultados" className="space-y-2">
      <h3 className="font-semibold">Resultados</h3>
      {compactCards(results)}
    </section>
    <section aria-label="Alertas" className="space-y-2">
      <h3 className="font-semibold">Alertas</h3>
      {compactCards(alerts)}
      {fox}
      {completeRoster && <p className="text-xs text-slate-400">
        Planes registrados en NAVE.Plan del {report.period.start} al {report.today < report.period.end ? report.today : report.period.end}
        {' · Padrón elegible del filtro seleccionado.'}
      </p>}
      <p className="text-xs text-slate-400">Señas registradas en OP Cantadas. Sin total cuando falta cobertura. Scoring requiere cobertura y vínculos SX verificables.</p>
    </section>
  </>;
  return <section aria-label="Indicadores del nivel seleccionado" className="space-y-4">
    <h3 className="text-lg font-semibold">Indicadores del nivel seleccionado</h3>
    <dl className={compact ? "grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6" : "grid gap-3 sm:grid-cols-2 xl:grid-cols-4"}>
      {cards.map(([label, value]) => <div key={label} className="rounded-xl border border-sky-800/70 bg-gradient-to-br from-sky-950 to-slate-900 p-4">
        <dt className="text-sm text-slate-300">{label}</dt>
        <dd className="mt-2 text-xl font-semibold tabular-nums" style={label.startsWith('Vendedores con') && typeof value === 'number' ? riskColor(value) : undefined}>{value ?? 'No disponible'}</dd>
      </div>)}
    </dl>
    <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
      <h4 className="font-medium">{compact ? "Ventas por marca" : "Ventas y scoring aprobado por marca"}</h4>
      {byBrand.size ? <ul className="mt-2 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {[...byBrand].sort(([a], [b]) => a.localeCompare(b)).map(([brand, counts]) => <li key={brand} className="rounded bg-slate-950 p-2 text-sm">
          <strong>{brand}</strong> · {counts.sales} ventas{!compact && (' · ' + (operations ? counts.approved : '—') + ' aprobadas')}
        </li>)}
      </ul> : <p className="mt-2 text-sm text-slate-400">Sin registros para este alcance.</p>}
    </div>
    <p className="text-xs text-slate-400">Cero planes requiere cobertura certificada. Cobro total, seña y descuento requieren los campos de Parte Diario. Las anuladas se atribuyen al período de la venta. El total está pendiente de verificar el vínculo con Operaciones, el estado vigente en Scoring y las sustituciones por SX. Los datos ingresados y sin gestión figuran en el corte de Fox.</p>
  </section>;
}
