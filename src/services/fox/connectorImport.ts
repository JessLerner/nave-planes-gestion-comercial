import { parseFoxLeadReport } from './parseFoxLeadReport';
import { confirmFoxReport, submitFoxReport } from './submitFoxReport';

/** Uses the same parser and authenticated transport as the manual import. */
export async function importConnectorReport(input:{accessToken:string; base64:string; periodStart:string; periodEnd:string; extractedAt:string}) {
  const binary = atob(input.base64);
  const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
  const file = new File([bytes], 'reporte-fox.xls');
  const preview = await parseFoxLeadReport(file);
  const result = await submitFoxReport({accessToken:input.accessToken, snapshotDate:input.periodEnd, periodStart:input.periodStart, extractedAt:input.extractedAt, fileName:file.name, preview});
  if (!result.runId || typeof result.stored !== 'number' || !(await confirmFoxReport(input.accessToken, {periodStart:input.periodStart,periodEnd:input.periodEnd,extractedAt:input.extractedAt,stored:result.stored}))) {
    throw new Error('Importación sin confirmación del corte vigente.');
  }
  return result;
}
