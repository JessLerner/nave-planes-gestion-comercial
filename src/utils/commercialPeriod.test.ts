import test from 'node:test';
import assert from 'node:assert/strict';
import { argentinaDate, commercialMonthBounds, resolveCommercialPeriod } from './commercialPeriod';

test('el mes actual sigue el cambio de día en Argentina', () => {
  assert.equal(argentinaDate(new Date('2026-12-01T02:59:00Z')), '2026-11-30');
  assert.equal(argentinaDate(new Date('2026-12-01T03:00:00Z')), '2026-12-01');
});

test('usa el período oficial activo aunque empiece el mes anterior', () => {
  const october = { start: '2026-10-01', end: '2026-11-02', target: 6 };
  const november = { start: '2026-11-03', end: '2026-12-02', target: 4 };
  assert.deepEqual(resolveCommercialPeriod('2026-11', '2026-11-28', [november, october]), {
    ...november, open: true,
  });
});

test('una consulta mensual sin configuración inequívoca conserva los límites calendario', () => {
  const periods = [
    { start: '2026-11-10', end: '2026-12-08', target: 4 },
    { start: '2026-10-12', end: '2026-11-09', target: 5 },
  ];
  assert.deepEqual(resolveCommercialPeriod('2026-11', '2026-12-12', periods), {
    start: '2026-11-01', end: '2026-11-30', target: null, open: false,
  });
  assert.deepEqual(commercialMonthBounds('2028-02'), { start: '2028-02-01', end: '2028-02-29' });
  assert.equal(commercialMonthBounds('2026-13'), null);
});

test('un período cerrado conserva las fechas configuradas', () => {
  const november = { start: '2026-11-02', end: '2026-11-29', target: 5 };
  assert.deepEqual(resolveCommercialPeriod('2026-11', '2026-12-01', [november]), {
    ...november, open: false,
  });
});
