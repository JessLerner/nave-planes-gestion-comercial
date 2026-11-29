import type { FoxLeadReportPreview } from './parseFoxLeadReport';

export type FoxImportResult = { success?: boolean; message?: string; stored?: number; unmappedRows?: number; runId?: string; repeated?: boolean };

/** Shared authenticated transport for the manual importer and connector. */
export async function submitFoxReport(input: {
  accessToken: string;
  snapshotDate: string;
  periodStart: string;
  extractedAt: string;
  fileName: string;
  preview: FoxLeadReportPreview;
}): Promise<FoxImportResult> {
  const { accessToken, snapshotDate, periodStart, extractedAt, fileName, preview } = input;
  if (!accessToken || !snapshotDate || !periodStart || periodStart > snapshotDate || !extractedAt || preview.invalidRows > 0 || preview.rows.length === 0 || preview.rows.length > 20000) {
    throw new Error('El reporte o la sesión no son válidos para importar.');
  }
  const response = await fetch('/api/fox-leads-import', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ snapshotDate, periodStart, periodEnd: snapshotDate, extractedAt: new Date(extractedAt).toISOString(), fileName, fileHash: preview.sha256, leads: preview.rows }),
  });
  const result = await response.json() as FoxImportResult;
  if (!response.ok || !result.success) throw new Error(result.message || 'La importación fue rechazada.');
  return result;
}

/** Confirm that metrics now refer to the run acknowledged by the importer. */
export async function confirmFoxReport(accessToken: string, runId: string): Promise<boolean> {
  if (!accessToken || !runId) return false;
  const response = await fetch('/api/fox-leads-metrics', {headers:{Authorization:`Bearer ${accessToken}`}});
  if (!response.ok) return false;
  const body = await response.json() as {success?:boolean; sync?:{lastSuccessfulRun?:{id?:string}}};
  return body.success === true && body.sync?.lastSuccessfulRun?.id === runId;
}
