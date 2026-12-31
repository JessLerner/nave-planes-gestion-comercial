import { ScoringStatus, BrandType, LeadSource, type SalesOperation } from '../types';
import { formatOperationalDate } from './operationalCalendar';

/**
 * Uses the configured team target or suggests one from the active seller count.
 */
export function calculateTeamTarget(
  defaultTargetPerSeller: number,
  activeSellersCount: number,
  targetOverride?: number
): number {
  if (targetOverride && targetOverride > 0) {
    return targetOverride;
  }
  return Math.round(defaultTargetPerSeller * activeSellersCount);
}

/**
 * Calculates Mon-Sat working days between start and end date (Sundays excluded).
 * Returns total days, elapsed days, and remaining days.
 */
export function calculateWorkingDays(
  startDateStr: string,
  endDateStr: string,
  currentDateStr?: string,
  excludedDates: readonly string[] = []
): {
  totalWorkingDays: number;
  elapsedWorkingDays: number;
  remainingWorkingDays: number;
  completionRate: number;
} {
  // `new Date('YYYY-MM-DD')` is interpreted as UTC. In Argentina that moves
  // midnight to the preceding local day and corrupts weekday calculations.
  const parseCalendarDate = (value: string) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return new Date(value);
    return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  };
  const start = parseCalendarDate(startDateStr);
  const end = parseCalendarDate(endDateStr);
  const current = currentDateStr ? parseCalendarDate(currentDateStr) : new Date();

  let total = 0;
  let elapsed = 0;

  const excluded = new Set(excludedDates.map(date => parseCalendarDate(date).getTime()));
  const temp = new Date(start);
  while (temp <= end) {
    const dayOfWeek = temp.getDay(); // 0 is Sunday
    if (dayOfWeek !== 0 && !excluded.has(temp.getTime())) {
      total++;
      if (temp <= current) {
        elapsed++;
      }
    }
    temp.setDate(temp.getDate() + 1);
  }

  const remaining = Math.max(0, total - elapsed);
  const completionRate = total > 0 ? elapsed / total : 0;

  return {
    totalWorkingDays: total,
    elapsedWorkingDays: elapsed,
    remainingWorkingDays: remaining,
    completionRate,
  };
}

/**
 * Calculates commercial pacing and month-end projection.
 */
export function calculatePacing(
  currentSales: number,
  target: number,
  elapsedWorkingDays: number,
  totalWorkingDays: number
): {
  dailyPace: number;
  requiredDailyPace: number;
  projectedSales: number;
  targetAchievementPct: number;
  pacingIndexPct: number; // >100% means ahead of schedule
} {
  const safeElapsed = Math.max(1, elapsedWorkingDays);
  const remainingDays = Math.max(0, totalWorkingDays - elapsedWorkingDays);
  const remainingSales = Math.max(0, target - currentSales);

  const dailyPace = Number((currentSales / safeElapsed).toFixed(2));
  const requiredDailyPace = remainingDays > 0 ? Number((remainingSales / remainingDays).toFixed(2)) : 0;
  
  // Month-end projection = currentSales + (dailyPace * remainingDays)
  const projectedSales = Math.round(currentSales + dailyPace * remainingDays);
  
  const targetAchievementPct = target > 0 ? Number(((currentSales / target) * 100).toFixed(1)) : 0;
  
  // Expected sales at this point: target * (elapsed / total)
  const expectedSalesNow = totalWorkingDays > 0 ? (target * (elapsedWorkingDays / totalWorkingDays)) : 0;
  const pacingIndexPct = expectedSalesNow > 0 ? Number(((currentSales / expectedSalesNow) * 100).toFixed(1)) : 100;

  return {
    dailyPace,
    requiredDailyPace,
    projectedSales,
    targetAchievementPct,
    pacingIndexPct,
  };
}

/**
 * STRICT BUSINESS RULE:
 * Operation can ONLY advance to "Apto Presentación a Fábrica" if Scoring is APPROVED.
 */
export function canPresentToFactory(scoringStatus: ScoringStatus): boolean {
  return scoringStatus === 'approved';
}

export function countSalesForAdvances(
  operations: readonly Pick<SalesOperation, 'date' | 'seller_id' | 'status'>[],
  startDate: string,
  requestDate: string,
) {
  const counts = new Map<string, number>();
  for (const operation of operations) {
    const date = operation.date.slice(0, 10);
    if (operation.seller_id && operation.status !== 'caido' && date >= startDate && date <= requestDate) {
      counts.set(operation.seller_id, (counts.get(operation.seller_id) ?? 0) + 1);
    }
  }
  return counts;
}

/** Checks the configured sales minimum, amount cap, and inclusive deadline. */
export function validateAdvanceEligibility(
  sellerSalesCount: number,
  minSalesRequired: number,
  requestedAmount: number,
  maxAdvanceAmount: number,
  requestDate: string,
  deadline: string | null
): {
  eligible: boolean;
  reasons: string[];
} {
  const reasons: string[] = [];

  if (sellerSalesCount < minSalesRequired) {
    reasons.push(
      `El vendedor posee ${sellerSalesCount} venta(s) cerrada(s). Se requieren como mínimo ${minSalesRequired} ventas para solicitar adelanto.`
    );
  }

  if (requestedAmount > maxAdvanceAmount) {
    reasons.push(
      `El monto solicitado ($${requestedAmount.toLocaleString('es-AR')}) supera el límite máximo permitido de $${maxAdvanceAmount.toLocaleString('es-AR')}.`
    );
  }

  if (requestedAmount <= 0) {
    reasons.push('El monto solicitado debe ser mayor a 0.');
  }

  if (!deadline) {
    reasons.push('No hay un período vigente para solicitar adelantos.');
  } else if (requestDate > deadline) {
    reasons.push(
      `El plazo para solicitar adelantos venció el ${formatOperationalDate(deadline)}.`
    );
  }

  return {
    eligible: reasons.length === 0,
    reasons,
  };
}

/**
 * Format currency in Argentine Pesos (ARS)
 */
export function formatARS(amount: number): string {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 0,
  }).format(amount);
}
