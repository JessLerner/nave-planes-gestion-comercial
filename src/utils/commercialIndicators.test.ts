import test from 'node:test';
import assert from 'node:assert/strict';
import { configuredCommercialTarget, commercialIndicators } from './commercialIndicators';

test('una meta explícita de cero es distinta de una meta sin configurar', () => {
  assert.equal(configuredCommercialTarget(true, 0), 0);
  assert.equal(configuredCommercialTarget(true, null), null);
  assert.equal(configuredCommercialTarget(false, 10), null);
  assert.equal(commercialIndicators(3, 0, 5, 20)?.achievement, null);
});

test('usar ventas observadas permite proyectar aunque todavía no haya meta', () => {
  assert.deepEqual(commercialIndicators(5, null, 5, 20), {
    dailyPace: 1, projectedSales: 20, achievement: null, requiredDailyPace: null,
  });
  assert.equal(commercialIndicators(0, null, 5, 20)?.projectedSales, 0);
  assert.equal(commercialIndicators(0, null, 0, 20), null);
});
