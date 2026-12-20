import type { FoxLeadReportPreview } from './parseFoxLeadReport';

export type FoxImportResult = { success?: boolean; message?: string; stored?: number; unmappedRows?: number; runId?: string; alreadyCovered?: boolean; repeated?: boolean };

/** Shared authenticated transport for the manual importer and connector. */
export async function submitFoxReport(input: {
  accessToken: string;
  snapshotDate: string;
  periodStart: string;
  extractedAt: string;
  fileName: string;
  preview: FoxLeadReportPreview;
  autoDay?: string;
  reportMode?: 'official_month' | 'custom';
}): Promise<FoxImportResult> {
  const { accessToken, snapshotDate, periodStart, extractedAt, fileName, preview } = input;
  if (!accessToken || !snapshotDate || !periodStart || periodStart > snapshotDate || !extractedAt || preview.invalidRows > 0 || preview.rows.length === 0 || preview.rows.length > 20000) {
    throw new Error('El reporte o la sesión no son válidos para importar.');
  }
  const response = await fetch('/api/fox-leads-import', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ snapshotDate, periodStart, periodEnd: snapshotDate, extractedAt: new Date(extractedAt).toISOString(), fileName, fileHash: preview.sha256, leads: preview.rows, reportMode:input.reportMode,autoDay:input.autoDay }),
  });
  const result = await response.json() as FoxImportResult;
  if (!response.ok || !result.success) throw new Error(result.message || 'La importación fue rechazada.');
  return result;
}

/** Verify the visible cut using the existing metrics contract. */
export async function confirmFoxReport(accessToken: string, expected: { periodStart:string; periodEnd:string; extractedAt:string; stored:number }): Promise<boolean> {
  if (!accessToken || !Number.isInteger(expected.stored) || expected.stored <= 0) return false;
  const response = await fetch('/api/fox-leads-metrics', {headers:{Authorization:`Bearer ${accessToken}`}});
  if (!response.ok) return false;
  const body = await response.json() as {success?:boolean; ready?:boolean; summary?:{total_leads?:number}; sync?:{status?:string;lastSuccessfulRun?:{snapshot_date?:string;period_start?:string;period_end?:string;extracted_at?:string}}};
  const cut = body.sync?.lastSuccessfulRun;
  return body.success === true && body.ready === true && body.sync?.status === 'success'
    && body.summary?.total_leads === expected.stored
    && cut?.snapshot_date?.slice(0,10) === expected.periodEnd
    && cut?.period_start?.slice(0,10) === expected.periodStart
    && cut?.period_end?.slice(0,10) === expected.periodEnd
    && !!cut?.extracted_at && Date.parse(cut.extracted_at) === Date.parse(expected.extractedAt);
}
