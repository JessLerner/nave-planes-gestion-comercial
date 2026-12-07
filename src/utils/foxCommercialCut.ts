const metrics = ['total_leads', 'sin_gestion', 'con_gestion', 'abiertos', 'cerrados', 'vendidos'] as const;
type Metric = typeof metrics[number];
type Counts = Record<Metric, number>;

export type FoxCutScope = { teamIds: readonly string[]; sellerId: string };
export type FoxCommercialCut = { date: string; counts: Counts };

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;

export function foxCutRequest(scope: FoxCutScope): string | null {
  if (scope.teamIds.length === 0) return null;
  const teamId = scope.teamIds.length === 1 ? scope.teamIds[0] : 'all';
  return '/api/fox-leads-metrics?' + new URLSearchParams({ teamId });
}

export function selectFoxCommercialCut(value: unknown, scope: FoxCutScope): FoxCommercialCut | null {
  const payload = asRecord(value);
  if (payload?.success !== true || payload.ready !== true || !Array.isArray(payload.bySeller)) return null;
  const run = asRecord(asRecord(payload.sync)?.lastSuccessfulRun);
  const rawDate = run?.snapshot_date ?? asRecord(payload.summary)?.snapshot_date;
  if (typeof rawDate !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(rawDate)) return null;

  const visible = new Set(scope.teamIds);
  const counts: Counts = { total_leads: 0, sin_gestion: 0, con_gestion: 0, abiertos: 0, cerrados: 0, vendidos: 0 };
  for (const item of payload.bySeller) {
    const row = asRecord(item);
    if (!row || typeof row.team_id !== 'string' || !visible.has(row.team_id)
      || (scope.sellerId && row.seller_id !== scope.sellerId)) continue;
    for (const metric of metrics) {
      const count = row[metric];
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) return null;
      counts[metric] += count;
    }
  }
  return counts.total_leads > 0 ? { date: rawDate.slice(0, 10), counts } : null;
}
