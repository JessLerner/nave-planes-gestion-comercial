import test from 'node:test';
import assert from 'node:assert/strict';
import { officialTarget, overviewMetrics, sellersWithZeroPlans } from './administrativeOverview';
import { COMMERCIAL_GOAL_BRANDS } from './commercialGoals';

test('Empresa conserva sólo la revisión más reciente por marca y evita metas parciales', () => {
  const goals = COMMERCIAL_GOAL_BRANDS.map((brand, i) => ({ brand, id: String(i + 1), kind: 'official_brand' as const, value: 10 }));
  assert.equal(officialTarget(goals.slice(1)).target, null);
  assert.equal(officialTarget([{ ...goals[0], id: '10', value: 12 }, ...goals,
    { ...goals[0], id: '11', kind: 'ideal_team', value: 80 }]).target, 62);
});

test('Ritmo del calendario, aporte grupal único, cobertura sin certificar y ausencia de datos', () => {
  const period = { start: '2026-12-07', end: '2026-12-13' };
  const result = overviewMetrics(period, '2026-12-09', 12, [
    { seller_id: 'a', count: 3 }, { seller_id: null, count: 1 },
  ]);
  assert.deepEqual([result.total, result.zero, result.projected, result.required], [4, null, 8, 8/3]);
  assert.equal(result.days.totalWorkingDays, 6);
  const missing = overviewMetrics(period, '2026-12-09', null, []);
  assert.deepEqual([missing.total, missing.zero, missing.percent, missing.projected], [null,null,null,null]);
});

test('Cero planes distingue cobertura, cero observado y casos sin ventas', () => {
  const sales = [{seller_id:'a', count:1}, {seller_id:null, count:2}];
  assert.equal(sellersWithZeroPlans(true, ['a'], sales), 0);
  assert.equal(sellersWithZeroPlans(true, ['a','b','b'], sales), 1);
  assert.equal(sellersWithZeroPlans(false, ['a','b'], sales), null);
});
