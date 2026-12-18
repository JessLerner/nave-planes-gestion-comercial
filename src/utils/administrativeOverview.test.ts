import test from 'node:test';
import assert from 'node:assert/strict';
import { officialTarget, overviewMetrics } from './administrativeOverview';
import { COMMERCIAL_GOAL_BRANDS } from './commercialGoals';

test('Empresa conserva sólo la revisión más reciente por marca y evita metas parciales', () => {
  const goals = COMMERCIAL_GOAL_BRANDS.map((brand, i) => ({ brand, id: String(i + 1), kind: 'official_brand' as const, value: 10 }));
  assert.equal(officialTarget(goals.slice(1)).target, null);
  assert.equal(officialTarget([{ ...goals[0], id: '10', value: 12 }, ...goals,
    { ...goals[0], id: '11', kind: 'ideal_team', value: 80 }]).target, 62);
});

test('Ritmo del calendario, aporte grupal único, padrón sin duplicados y ausencia de datos', () => {
  const period = { start: '2026-12-07', end: '2026-12-13' };
  const roster = [{ id: 'a' }, { id: 'b' }, { id: 'a' }];
  const result = overviewMetrics(period, '2026-12-09', 12, roster, [
    { seller_id: 'a', count: 3 }, { seller_id: null, count: 1 },
  ]);
  assert.deepEqual([result.total, result.active, result.zero, result.projected, result.required], [4, 2, 1, 8, 8/3]);
  assert.equal(result.days.totalWorkingDays, 6);
  const missing = overviewMetrics(period, '2026-12-09', null, roster, []);
  assert.deepEqual([missing.total, missing.zero, missing.percent, missing.projected], [null,null,null,null]);
});
