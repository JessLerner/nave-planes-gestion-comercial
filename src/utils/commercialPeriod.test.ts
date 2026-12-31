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

test('diciembre no abre un período vencido ni uno futuro', () => {
  const november = { id: 'november', start: '2026-11-02', end: '2026-12-01', target: 5 };
  const december = { id: 'december', start: '2026-12-02', end: '2026-12-31', target: 5 };
  assert.equal(resolveCommercialPeriod('2026-12', '2026-12-01', [december]).target, null);
  assert.deepEqual(resolveCommercialPeriod('2026-12', '2026-12-02', [november]), {
    start: '2026-12-01', end: '2026-12-31', target: null, open: false,
  });
});

test('selecciona fechas explícitas cuando dos calendarios comerciales se solapan', () => {
  const first = { id: 'first', start: '2026-11-01', end: '2026-11-30', target: 6 };
  const second = { id: 'second', start: '2026-11-24', end: '2026-12-06', target: 4 };
  const today = '2026-11-28';
  assert.deepEqual(resolveCommercialPeriod('2026-11', today, [second, first]), {
    start: '2026-11-01', end: '2026-11-30', target: null, open: false,
  });
  assert.deepEqual(resolveCommercialPeriod('2026-11', today, [second, first], 'second'), {
    start: second.start, end: second.end, target: second.target, open: true,
  });
  assert.equal(resolveCommercialPeriod('2026-11', today, [second, first], 'calendar').target, null);
});
test('octubre sólo aparece en diciembre si existe un período oficial que realmente sigue abierto', () => {
  const october = { id: 'october', start: '2026-10-01', end: '2026-10-31', target: 5 };
  assert.deepEqual(resolveCommercialPeriod('2026-12', '2026-12-09', [october]), {
    start: '2026-12-01', end: '2026-12-31', target: null, open: false,
  });
  assert.deepEqual(resolveCommercialPeriod('2026-10', '2026-12-09', [october], 'october'), {
    start: october.start, end: october.end, target: october.target, open: false,
  });
});

test('el 2 de enero se abre el nuevo período por fecha argentina, sin recuperar diciembre automáticamente', () => {
  const december = { id: 'december', start: '2026-11-30', end: '2026-12-30', target: 6 };
  const january = { id: 'january', start: '2027-01-02', end: '2027-01-29', target: 7 };
  const periods = [january, december];
  const beforeOpening = argentinaDate(new Date('2027-01-02T02:59:59Z'));
  const atOpening = argentinaDate(new Date('2027-01-02T03:00:00Z'));

  assert.equal(resolveCommercialPeriod('2027-01', beforeOpening, periods).target, null);
  assert.deepEqual(resolveCommercialPeriod('2027-01', atOpening, periods), {
    start: january.start, end: january.end, target: january.target, open: true,
  });
  assert.deepEqual(resolveCommercialPeriod('2026-12', atOpening, periods, december.id), {
    start: december.start, end: december.end, target: december.target, open: false,
  });
});
