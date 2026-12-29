import assert from 'node:assert/strict';
import test from 'node:test';
import type { ScoringSourceRow } from '../../types';
import { pacingScoring } from './pacingScoring';

const row = (id: string, sx: string, state: string, extras: Partial<ScoringSourceRow> = {}): ScoringSourceRow =>
  ({ id, brand: 'Fiat', subscription_number: sx, observed_category: state, teamId: 'team', period: '2026-12', ...extras });

test('matches nominal visible cards, including duplicate and conflicting rows', () => {
  const result = pacingScoring([
    row('1', 'SX1', 'aprobada'), row('2', ' sx1 ', 'APROBADO'), row('3', 'SX2', 'rechazada'),
    row('4', 'SX3', 'rechazado'), row('5', 'SX3', 'aprobado'),
    row('6', 'SX4', 'aprobado', { teamId: undefined }), row('7', 'SX5', 'aprobado', { teamId: 'other' }),
    row('8', 'SX6', 'aprobado', { period: '2026-11' }), row('9', 'SX1', 'aprobado', { brand: 'Jeep' }),
  ], '2026-12', 'team', 'gerente');
  assert.equal(result.approved, 4);
  assert.equal(result.rejected, 2);
  assert.equal(result.duplicates, 2);
  assert.deepEqual(result.issues.map(issue => issue.row.id).sort(), ['4', '5']);
  assert.equal(pacingScoring([], '2026-12', 'team', 'gerente').hasRows, false);
});
