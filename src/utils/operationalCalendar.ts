import { commercialMonthBounds } from './commercialPeriod';

export type OperationalPeriodParameters = {
  minSalesForAdvance: number;
  maxAdvanceAmount: string;
  defaultTeamTargetPerSeller: number;
};

export type OperationalPeriod = {
  id: string; start: string; end: string; closed?: boolean; exclusions?: string[];
  advanceDeadline?: string; parameters?: OperationalPeriodParameters;
};

export const defaultPeriodParameters: OperationalPeriodParameters = {
  minSalesForAdvance: 2,
  maxAdvanceAmount: '0.00',
  defaultTeamTargetPerSeller: 0,
};

export const maxPeriodCount = 2147483647;
export const maxPeriodAdvanceAmount = '999999999999.99';

export function isPeriodParameters(value: unknown): value is OperationalPeriodParameters {
  if (!value || typeof value !== 'object') return false;
  const { minSalesForAdvance, maxAdvanceAmount, defaultTeamTargetPerSeller } = value as Partial<OperationalPeriodParameters>;
  const validCount = (count: unknown) =>
    typeof count === 'number' && Number.isInteger(count) && count >= 0 && count <= maxPeriodCount;
  return validCount(minSalesForAdvance) && validCount(defaultTeamTargetPerSeller) &&
    typeof maxAdvanceAmount === 'string' && /^\d{1,12}(?:\.\d{1,2})?$/.test(maxAdvanceAmount);
}

export function samePeriodParameters(first: OperationalPeriodParameters | undefined, second: OperationalPeriodParameters | undefined) {
  return first === second || Boolean(first && second &&
    first.minSalesForAdvance === second.minSalesForAdvance &&
    Number(first.maxAdvanceAmount) === Number(second.maxAdvanceAmount) &&
    first.defaultTeamTargetPerSeller === second.defaultTeamTargetPerSeller);
}

export const formatOperationalDate = (date: string) => date.split('-').reverse().join('/');

export function isOperationalDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const month = commercialMonthBounds(value.slice(0, 7));
  return Boolean(month && value >= month.start && value <= month.end);
}

export function periodState(period: Pick<OperationalPeriod, 'start' | 'end' | 'closed'>, today: string) {
  return period.closed || today > period.end ? 'closed' : today < period.start ? 'future' : 'open';
}

export function calendarDays(month: string) {
  const bounds = commercialMonthBounds(month);
  if (!bounds) return [];
  const weekday = new Date(bounds.start + 'T00:00:00Z').getUTCDay();
  const blanks = Array<string | null>((weekday + 6) % 7).fill(null);
  const dates = Array.from({ length: Number(bounds.end.slice(-2)) }, (_, index) =>
    `${month}-${String(index + 1).padStart(2, '0')}`);
  return [...blanks, ...dates];
}

export function adjacentCalendarMonth(month: string, move: number) {
  const [year, value] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, value - 1 + move, 1));
  return date.toISOString().slice(0, 7);
}
