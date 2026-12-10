// Candidate contract only. Not wired to the deployed handler or a database.
import { canonicalBrand, normalizeText, observedScoringState, parseScoringDate, scoringSourceKey, valueFor, type SheetRow } from './scoring-utils.ts';

export type AtomicScoringInput = {
  requestId: string;
  brand: string;
  sheets: Array<{ name: string; rows: Array<{ source: SheetRow; expectedVersion: string | null }> }>;
};

export type AtomicScoringRecord = {
  sourceKey: string;
  subscription: string;
  sheet: string;
  date: string;
  observedState: string;
  clientName: string;
  sellerName: string;
  supervisorName: string;
  administratorName: string;
  rejectionReason1: string;
  rejectionReason2: string;
  approvalReason: string;
  cancellationReason: string;
  comments: string;
  expectedVersion: string | null;
  source: SheetRow;
};

export type AtomicScoringBatch = { requestId: string; brand: string; records: AtomicScoringRecord[] };
export type BatchIssue = { code: 'INVALID_REQUEST' | 'MISSING_SX' | 'INVALID_DATE' | 'DUPLICATE_SX' | 'INVALID_VERSION'; sheetIndex?: number; rowIndex?: number };
export type PreparedBatch = { ok: true; batch: AtomicScoringBatch } | { ok: false; issues: BatchIssue[] };

/** Validate the entire selection before asking the transaction boundary to write. */
export function prepareAtomicScoringBatch(input: AtomicScoringInput): PreparedBatch {
  const requestId = normalizeText(input?.requestId);
  const brand = canonicalBrand(input?.brand);
  if (!requestId || requestId.length > 160 || !brand || brand.length > 80 || !Array.isArray(input.sheets) || !input.sheets.length) {
    return { ok: false, issues: [{ code: 'INVALID_REQUEST' }] };
  }
  const records: AtomicScoringRecord[] = [];
  const issues: BatchIssue[] = [];
  const seen = new Set<string>();
  let count = 0;
  for (const [sheetIndex, sheet] of input.sheets.entries()) {
    if (!sheet || !normalizeText(sheet.name) || !Array.isArray(sheet.rows)) return { ok: false, issues: [{ code: 'INVALID_REQUEST' }] };
    for (const [rowIndex, entry] of sheet.rows.entries()) {
      count += 1;
      if (count > 5000 || !entry || !entry.source || typeof entry.source !== 'object' || Array.isArray(entry.source)) {
        return { ok: false, issues: [{ code: 'INVALID_REQUEST' }] };
      }
      const subscription = valueFor(entry.source, 'SX');
      const date = parseScoringDate(valueFor(entry.source, 'FECHA'));
      const location = { sheetIndex, rowIndex };
      if (!subscription || subscription.length > 160) issues.push({ code: 'MISSING_SX', ...location });
      if (!date) issues.push({ code: 'INVALID_DATE', ...location });
      if (entry.expectedVersion !== null && (typeof entry.expectedVersion !== 'string' || !entry.expectedVersion.trim())) issues.push({ code: 'INVALID_VERSION', ...location });
      const sourceKey = scoringSourceKey(brand, subscription);
      if (subscription && seen.has(sourceKey)) issues.push({ code: 'DUPLICATE_SX', ...location });
      seen.add(sourceKey);
      if (subscription && date) records.push({ sourceKey, subscription, sheet: sheet.name, date, observedState: observedScoringState(entry.source),
        clientName: valueFor(entry.source, 'CLIENTE'), sellerName: valueFor(entry.source, 'VENDEDOR'),
        supervisorName: valueFor(entry.source, 'SUPERVISOR'), administratorName: valueFor(entry.source, 'ADM'),
        rejectionReason1: valueFor(entry.source, 'MOTIVO RECHAZO 1'), rejectionReason2: valueFor(entry.source, 'MOTIVO RECHAZO 2'),
        approvalReason: valueFor(entry.source, 'MOTIVO APROBADO'), cancellationReason: valueFor(entry.source, 'MOTIVO ANULADO'),
        comments: valueFor(entry.source, 'COMENTARIOS'), expectedVersion: entry.expectedVersion, source: entry.source });
    }
  }
  if (!count) return { ok: false, issues: [{ code: 'INVALID_REQUEST' }] };
  return issues.length ? { ok: false, issues } : { ok: true, batch: { requestId, brand, records } };
}

// The implementation must be one database transaction, including request
// deduplication, version checks, snapshots, run and history. No implementation
// is supplied here: PostgreSQL semantics require an isolated integration test.
export interface AtomicScoringStore<Result> {
  commitOnce(batch: AtomicScoringBatch): Promise<Result>;
}

export async function commitPreparedScoring<Result>(input: AtomicScoringInput, store: AtomicScoringStore<Result>): Promise<PreparedBatch | { ok: true; result: Result }> {
  const prepared = prepareAtomicScoringBatch(input);
  if (!prepared.ok) return prepared;
  return { ok: true, result: await store.commitOnce(prepared.batch) };
}
