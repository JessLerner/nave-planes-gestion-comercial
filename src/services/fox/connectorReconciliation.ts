/** A match prevents another transfer; absence is not proof that an import failed. */
export function matchingPersistedCut(body: any, pending: {periodStart: string; periodEnd: string; extractedAt: string}) {
  const cut = body?.sync?.lastSuccessfulRun;
  const stored = body?.summary?.total_leads;
  const importedAt = cut?.created_at;
  const found = body?.success === true && body?.ready === true && body?.sync?.status === 'success'
    && Number.isInteger(stored) && stored > 0 && cut?.period_start?.slice(0,10) === pending.periodStart
    && cut?.period_end?.slice(0,10) === pending.periodEnd && !!cut?.extracted_at
    && Date.parse(cut.extracted_at) === Date.parse(pending.extractedAt)
    && !!importedAt && Number.isFinite(Date.parse(importedAt));
  return {found, stored, importedAt};
}
