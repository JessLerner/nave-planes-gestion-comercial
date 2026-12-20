import { parseFoxLeadReport } from './parseFoxLeadReport';
import { submitFoxReport } from './submitFoxReport';

/** Uses the same parser and authenticated transport as the manual import. */
export async function importConnectorReport(input:{accessToken:string; base64:string; periodStart:string; periodEnd:string; extractedAt:string; autoDay?:string; reportMode?:'official_month'|'custom'}) {
  const binary = atob(input.base64);
  const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
  const file = new File([bytes], 'reporte-fox.xls');
  const preview = await parseFoxLeadReport(file);
  const result = await submitFoxReport({accessToken:input.accessToken, snapshotDate:input.periodEnd, periodStart:input.periodStart, extractedAt:input.extractedAt, fileName:file.name, preview, reportMode:input.reportMode,autoDay:input.autoDay});
  // The import endpoint returns this run ID only after commit (or a known repeat).
  if (!result.runId || !Number.isInteger(result.stored) || (result.stored ?? 0) <= 0) {
    throw new Error('Importación sin confirmación de la corrida.');
  }
  return result;
}
