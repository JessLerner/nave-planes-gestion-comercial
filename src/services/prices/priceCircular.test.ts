import assert from 'node:assert/strict';
import test from 'node:test';
import { applyCircularFields, extractCircularDate, parseArgentineAmount, reviewedSegments, segmentFields, splitOfficialInstallment } from './priceCircular';

test('emisión verificable; una sola fecha explícita y válida', () => {
  assert.equal(extractCircularDate('Fecha de emisión: 16/11/2026. Vigencia: 20/11/2026'), '2026-11-16');
  assert.equal(extractCircularDate('Carga 17/11/2026. Vigencia 20/11/2026'), null);
  assert.equal(extractCircularDate('Fecha de emisión: 31/02/2026'), null);
  assert.equal(extractCircularDate('Fecha de emisión: 16/11/2026\nFecha de emisión: 17/11/2026'), null);
});

test('carga fuera de orden por campo, historial y preservación de los campos no modificados', () => {
  const original = { model: 'Original', value: 100, terms: 'Entrega original' };
  const initial = applyCircularFields(original, {}, original, { issuedOn: '2026-11-01', documentId: 'base' });
  const latest = applyCircularFields(initial.data, initial.history, { model: 'Actual', value: 200 }, { issuedOn: '2026-11-21', documentId: 'latest' });
  const late = applyCircularFields(latest.data, latest.history, { value: 150, terms: 'Entrega revisada' }, { issuedOn: '2026-11-12', documentId: 'late' });
  assert.deepEqual(late.data, { model: 'Actual', value: 200, terms: 'Entrega revisada' });
  assert.deepEqual(late.history.value.map(entry => entry.documentId), ['base', 'late', 'latest']);
  assert.deepEqual(latest.data, { model: 'Actual', value: 200, terms: 'Entrega original' });
  assert.deepEqual(original, { model: 'Original', value: 100, terms: 'Entrega original' });
});

test('una repetición es idempotente y un conflicto en cualquier fecha requiere revisión', () => {
  const source = { issuedOn: '2026-11-10', documentId: 'a' };
  const first = applyCircularFields({ value: 10 }, {}, { value: 15 }, source);
  const latest = applyCircularFields(first.data, first.history, { value: 20 }, { issuedOn: '2026-11-11', documentId: 'b' });
  const repeated = applyCircularFields(latest.data, latest.history, { value: 15 }, source);
  assert.deepEqual(repeated.changed, []);
  assert.deepEqual(repeated.history, latest.history);
  assert.throws(() => applyCircularFields(latest.data, latest.history, { value: 17 }, { ...source, documentId: 'c' }), /conflicto a igual fecha/);
  assert.throws(() => applyCircularFields(latest.data, latest.history, { value: 17 }, { ...source, issuedOn: '' }), /fecha de emisión/);
});

test('lectura argentina y sellado incluido o adicional sin duplicación', () => {
  assert.equal(parseArgentineAmount('$505.985,25'), 505985.25);
  assert.equal(parseArgentineAmount('505 985,25'), 505985.25);
  assert.equal(parseArgentineAmount('505985,25'), 505985.25);
  assert.equal(parseArgentineAmount('5.985.25'), null);
  assert.deepEqual(splitOfficialInstallment(505985.25, 25.10, true), { quotaValue: 505960.15, stampValue: 25.10 });
  assert.deepEqual(splitOfficialInstallment(505985.25, 25.10, false), { quotaValue: 505985.25, stampValue: 25.10 });
  assert.throws(() => splitOfficialInstallment(10, 11, true), /sellado/);
});

test('un cambio parcial por tramo mantiene cuotas y sellados ajenos al rango', () => {
  const original = segmentFields([{ from: 2, to: 6, quotaValue: 110, stampValue: 5 }]);
  const base = applyCircularFields({}, {}, original, { issuedOn: '2026-11-01', documentId: 'a' });
  const latest = applyCircularFields(base.data, base.history, segmentFields([{ from: 3, to: 4, quotaValue: 120, stampValue: 3 }]), { issuedOn: '2026-11-12', documentId: 'b' });
  assert.deepEqual(reviewedSegments(latest.data, 6), [
    { from: 2, to: 2, quotaValue: 110, stampValue: 5 },
    { from: 3, to: 4, quotaValue: 120, stampValue: 3 },
    { from: 5, to: 6, quotaValue: 110, stampValue: 5 },
  ]);
  assert.throws(() => reviewedSegments(latest.data, 7), /Faltan importes/);
  assert.throws(() => segmentFields([{ from: 2, to: 4, quotaValue: 20 }, { from: 4, to: 6, quotaValue: 30 }]), /superpuestos/);
});
