import { commercialMonthBounds } from './commercialPeriod';

export type OperationalPeriod = { id: string; start: string; end: string; closed?: boolean; exclusions?: string[]; advanceDeadline?: string };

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
