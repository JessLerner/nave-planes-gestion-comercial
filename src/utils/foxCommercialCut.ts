import { argentinaDate, commercialMonthBounds } from './commercialPeriod';

const metrics = ['total_leads', 'sin_gestion', 'con_gestion', 'abiertos', 'cerrados', 'vendidos'] as const;
type Metric = typeof metrics[number];
type Counts = Record<Metric, number>;

export type FoxCutScope = { teamIds: readonly string[]; sellerId: string; managerId?: string; allCrm?: boolean };
export type FoxCommercialCut = { date: string; counts: Counts };

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;

export function foxCutRequest(scope: FoxCutScope, month?: string, currentMonth?: string): string | null {
  if (!scope.allCrm && scope.teamIds.length === 0) return null;
  const teamId = !scope.allCrm && scope.teamIds.length === 1 ? scope.teamIds[0] : 'all';
  if (month !== undefined && (!commercialMonthBounds(month) || !currentMonth || month > currentMonth)) return null;
  const endpoint = month === currentMonth ? 'fox-leads-metrics' : 'fox-monthly-history';
  return '/api/' + endpoint + '?' + new URLSearchParams({ teamId });
}

export function selectFoxCommercialCut(value: unknown, scope: FoxCutScope): FoxCommercialCut | null {
  const payload = asRecord(value);
  if (payload?.success !== true || payload.ready !== true || !Array.isArray(payload.bySeller)) return null;
  const run = asRecord(asRecord(payload.sync)?.lastSuccessfulRun);
  const rawDate = run?.snapshot_date ?? asRecord(payload.summary)?.snapshot_date;
  if (typeof rawDate !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(rawDate)) return null;

  const summary = asRecord(payload.summary);
  if (scope.allCrm && summary && metrics.every(metric => Number.isSafeInteger(summary[metric]) && Number(summary[metric]) >= 0)) {
    return { date: rawDate.slice(0, 10), counts: Object.fromEntries(metrics.map(metric => [metric, summary[metric]])) as Counts };
  }
  return sumVisible(payload.bySeller, scope, rawDate.slice(0, 10));
}

function sumVisible(rows: unknown[], scope: FoxCutScope, date: string): FoxCommercialCut | null {
  const visible = new Set(scope.teamIds);
  const counts: Counts = { total_leads: 0, sin_gestion: 0, con_gestion: 0, abiertos: 0, cerrados: 0, vendidos: 0 };
  for (const item of rows) {
    const row = asRecord(item);
    if (!row || typeof row.team_id !== 'string' || !visible.has(row.team_id)
      || (scope.sellerId && row.seller_id !== scope.sellerId)) continue;
    for (const metric of metrics) {
      const count = row[metric];
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return null;
      counts[metric] += count;
    }
  }
  return counts.total_leads > 0 ? { date, counts } : null;
}

export function foxExtractionDate(value: unknown, today: string): string | null {
  const run = asRecord(asRecord(asRecord(value)?.sync)?.lastSuccessfulRun);
  const stamp = run?.extracted_at;
  if (typeof stamp !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(stamp) || !Number.isFinite(Date.parse(stamp))) return null;
  const date = argentinaDate(new Date(stamp));
  return date <= today ? date : null;
}

export function isCurrentFoxCut(value: unknown, month: string) {
  const payload = asRecord(value);
  const sync = asRecord(payload?.sync);
  const run = asRecord(sync?.lastSuccessfulRun);
  const summary = asRecord(payload?.summary);
  return sync?.status === 'success' && [run?.period_start, run?.period_end, run?.snapshot_date, summary?.snapshot_date]
    .every(date => typeof date === 'string' && date.startsWith(month + '-'));
}

export function selectFoxMonth(value: unknown, scope: FoxCutScope, month: string, currentMonth: string): FoxCommercialCut | null {
  const bounds = commercialMonthBounds(month);
  if (!bounds || month > currentMonth) return null;
  if (month === currentMonth) return isCurrentFoxCut(value, month) ? selectFoxCommercialCut(value, scope) : null;
  const data = asRecord(value);
  if (data?.success !== true || data.ready !== true || !Array.isArray(data.months)) return null;
  const cuts = data.months.filter(item => asRecord(item)?.month === month);
  if (cuts.length !== 1 || cuts[0].period_start !== bounds.start || cuts[0].period_end !== bounds.end) return null;
  const teams = Array.isArray(data.byTeam) ? data.byTeam.filter(t => asRecord(t)?.month === month) : [];
  if (!scope.sellerId) {
    return sumVisible(teams.filter(t => !scope.managerId || t.manager_staff_id === scope.managerId), scope, bounds.end);
  }
  if (!Array.isArray(data.bySeller)) return null;
  const sellers = data.bySeller.filter(row => asRecord(row)?.month === month && row.seller_id === scope.sellerId && scope.teamIds.includes(row.team_id));
  // Seller aggregates have no manager ID. Never attribute a split team by guessing.
  if (scope.managerId && sellers.some(row => {
    const matches = teams.filter(t => t.team_id === row.team_id);
    return !matches.length || matches.some(t => t.manager_staff_id !== scope.managerId);
  })) return null;
  return sumVisible(sellers, scope, bounds.end);
}
