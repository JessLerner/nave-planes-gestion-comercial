export type FoxImportIdentity = { extractedAt: string; hash: string; periodStart: string; periodEnd: string; snapshotDate: string };

export function compareFoxImport(next: FoxImportIdentity, current: FoxImportIdentity): 'newer' | 'repeat' | 'stale' {
  const difference = Date.parse(next.extractedAt) - Date.parse(current.extractedAt);
  if (difference > 0) return 'newer';
  if (difference === 0 && next.hash.toLowerCase() === current.hash.toLowerCase() && next.periodStart === current.periodStart && next.periodEnd === current.periodEnd && next.snapshotDate === current.snapshotDate) return 'repeat';
  return 'stale';
}
