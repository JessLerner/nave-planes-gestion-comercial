import { calculatePacing } from './businessLogic';

export function configuredCommercialTarget(open: boolean, value: number | null | undefined): number | null {
  return open && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function commercialIndicators(
  sales: number, target: number | null, elapsed: number, workingDays: number,
) {
  if (elapsed <= 0 || workingDays <= 0) return null;
  const pace = calculatePacing(sales, target ?? 0, elapsed, workingDays);
  return {
    dailyPace: pace.dailyPace,
    projectedSales: pace.projectedSales,
    achievement: target !== null && target > 0 ? pace.targetAchievementPct : null,
    requiredDailyPace: target !== null && elapsed < workingDays ? pace.requiredDailyPace : null,
  };
}

export function salesTeamTarget(sellerGoals: readonly (number | null | undefined)[]) {
  return Math.max(15, sellerGoals.reduce<number>((total, goal) => total + (goal ?? 0), 0));
}
