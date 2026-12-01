import assert from 'node:assert/strict';
import test from 'node:test';
import { compareFoxImport } from './importFreshness';

test('only newer extractions replace the current report; exact retries are idempotent', () => {
  const report = { extractedAt: '2026-11-28T12:00:00Z', hash: 'abc', periodStart: '2026-11-01', periodEnd: '2026-11-28', snapshotDate: '2026-11-28' };
  assert.equal(compareFoxImport(report, report), 'repeat');
  assert.equal(compareFoxImport({ ...report, periodEnd: '2026-11-27' }, report), 'stale');
  assert.equal(compareFoxImport({ ...report, extractedAt: '2026-11-28T11:59:59Z' }, report), 'stale');
  assert.equal(compareFoxImport({ ...report, extractedAt: '2026-11-28T12:01:00Z' }, report), 'newer');
});
