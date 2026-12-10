import assert from 'node:assert/strict';
import test from 'node:test';
import { commitPreparedScoring, prepareAtomicScoringBatch, type AtomicScoringInput } from './atomic-batch.ts';

const sample = (): AtomicScoringInput => ({
  requestId: 'synthetic-request', brand: 'Fiat',
  sheets: [{ name: 'A', rows: [{ source: { SX: 'synthetic-1', FECHA: '1/12/2026', ESTADO: 'VENCIDA' }, expectedVersion: null }] }],
});

test('retains SX and literal state with an explicit expected version', () => {
  const result = prepareAtomicScoringBatch(sample());
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.batch.records[0].subscription, 'synthetic-1');
    assert.equal(result.batch.records[0].observedState, 'VENCIDA');
    assert.equal(result.batch.records[0].date, '2026-12-01');
    assert.equal(result.batch.records[0].expectedVersion, null);
  }
});

test('blocks duplicate SX across sheets before invoking the store', async () => {
  const input = sample();
  input.sheets.push({ name: 'B', rows: [{ source: { SX: 'synthetic-1', FECHA: '02/12/2026', ESTADO: 'APROBADO' }, expectedVersion: null }] });
  let calls = 0;
  const result = await commitPreparedScoring(input, { async commitOnce() { calls += 1; return 'unexpected'; } });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.issues.some((issue) => issue.code === 'DUPLICATE_SX'), true);
  assert.equal(calls, 0);
});

test('invalid date, missing SX and absent version are reported without source data', () => {
  const input = sample();
  input.sheets[0].rows[0] = { source: { SX: '', FECHA: '1-dic', CLIENTE: 'synthetic-private' }, expectedVersion: undefined as unknown as null };
  const result = prepareAtomicScoringBatch(input);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.deepEqual(result.issues.map((issue) => issue.code), ['MISSING_SX', 'INVALID_DATE', 'INVALID_VERSION']);
    assert.equal(JSON.stringify(result).includes('synthetic-private'), false);
  }
});

test('passes a complete valid batch to one transaction boundary', async () => {
  let calls = 0;
  const result = await commitPreparedScoring(sample(), { async commitOnce(batch) { calls += 1; return batch.requestId; } });
  assert.equal(calls, 1);
  assert.deepEqual(result, { ok: true, result: 'synthetic-request' });
});
