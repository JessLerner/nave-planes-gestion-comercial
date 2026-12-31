import { COMMERCIAL_GOAL_BRANDS, type CommercialGoalRevision } from './commercialGoals';
import { calculateWorkingDays } from './businessLogic';

type Goal = Pick<CommercialGoalRevision, 'brand' | 'id' | 'kind' | 'value'>;

export function officialTarget(history: Goal[]) {
  const latest = new Map<string, Goal>();
  for (const row of history) {
    if (row.kind !== 'official_brand' || !COMMERCIAL_GOAL_BRANDS.includes(row.brand)) continue;
    const previous = latest.get(row.brand);
    if (!previous || BigInt(row.id) > BigInt(previous.id)) latest.set(row.brand, row);
  }
  const complete = COMMERCIAL_GOAL_BRANDS.every(brand => {
    const value = latest.get(brand)?.value;
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  });
  return {
    target: complete ? [...latest.values()].reduce((sum, row) => sum + row.value, 0) : null,
    coverage: latest.size,
  };
}

export function overviewMetrics(
  period: { start: string; end: string; exclusions?: string[] }, today: string, target: number | null,
  sales: { seller_id: string | null; count: number }[],
) {
  const days = calculateWorkingDays(period.start, period.end, today, period.exclusions);
  const total = sales.reduce((sum, row) => sum + row.count, 0) || null;
  const average = total && days.elapsedWorkingDays ? total / days.elapsedWorkingDays : null;
  const projected = average && today <= period.end ? Math.round(average * days.totalWorkingDays) : null;
  const goal = target && target > 0 ? target : null;
  const percent = total && goal ? total * 100 / goal : null;
  const required = total && goal && days.remainingWorkingDays
    ? Math.max(0, goal - total) / days.remainingWorkingDays : null;
  return { days, total, average, projected, required, percent,
    // Neither a partial roster nor the presence of sales certifies complete coverage.
    zero: null,
    status: !total ? 'Sin operaciones informadas' : !goal ? 'Sin meta comparable'
      : total >= goal ? 'Objetivo alcanzado' : !days.remainingWorkingDays ? 'Por debajo de la meta'
      : !average ? 'Sin ritmo disponible' : average * days.totalWorkingDays >= goal ? 'En ritmo' : 'Ritmo insuficiente',
  };
}

export function sellersWithZeroPlans(certified: boolean, sellerIds: Iterable<string>, sales: { seller_id: string | null; count: number }[]) {
  if (!certified) return null;
  const withSales = new Set(sales.filter(row => row.count > 0).map(row => row.seller_id));
  return [...new Set(sellerIds)].filter(id => !withSales.has(id)).length;
}
