import assert from 'node:assert/strict';
import test from 'node:test';
import { readScoringPresentationEvidence, reconcileScoringPresentations } from './commercial-scoring-presentations';

test('keeps undated external evidence separate and counts an operation once across months and stages', () => {
  const row = (id: string, sx: string, period: string, teamId = 'own') =>
    ({ id, brand: 'Fiat', subscription_number: sx, period, teamId });
  const result = reconcileScoringPresentations([
    row('1', 'A', '2026-12'), row('2', 'A', '2027-01'),
    row('3', 'B', '2027-01'), row('4', 'C', '2027-01', 'outside'),
  ], [
    { operationId: 'a', teamId: 'own', brand: 'Fiat', sx: 'A', internalConfirmedAt: null },
    { operationId: 'b', teamId: 'own', brand: 'Fiat', sx: 'B', internalConfirmedAt: '2027-01-01T03:00:00Z' },
  ]);
  assert.deepEqual(result.links.map(row => row.operationId), ['a', 'b']);
  assert.deepEqual(result.externalUndated, [{ team_id: 'own', count: 1 }]);
  assert.deepEqual(result.pending, { ambiguous: 0, contradiction: 0, unmatched: 0, unlinked: 0 });
});

test('keeps observed status separate and refuses conflicting states without discarding the link', () => {
  const candidate = { operationId: 'a', teamId: 'own', brand: 'Fiat', sx: 'A', internalConfirmedAt: null };
  const row = { id: '1', teamId: 'own', brand: 'Fiat', subscription_number: 'A', observed_category: 'aprobado' };
  assert.equal(reconcileScoringPresentations([row], [candidate]).links[0].observedState, 'APROBADO');
  const result = reconcileScoringPresentations([row, { ...row, id: '2', observed_category: 'rechazado' }], [candidate]);
  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].observedState, null);
  assert.equal(result.links[0].externalPresentedAt, null);
});

test('missing KV returns a specific reason without querying candidates', async () => {
  const db = {} as Parameters<typeof readScoringPresentationEvidence>[0];
  const result = await readScoringPresentationEvidence(db, undefined,
    { id: 'actor', role: 'supervisor', staff_member_id: 'staff' },
    async () => assert.fail('must not load candidates'));
  assert.deepEqual(result, { status: 'pending', reason: 'snapshot_binding_missing' });
});