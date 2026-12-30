import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileScoringPresentations } from './commercial-scoring-presentations';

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
