import test from 'node:test';
import assert from 'node:assert/strict';
import { preparePriceListUpdate, type ListVersion } from './priceListUpdate';

const base = (): ListVersion<{ model: string; value: number; segments: number[]; subscription: number }> => ({ id: 'v1', brand: 'Marca sintética', items: Array.from({ length: 8 }, (_, i) => ({ id: `p${i}`, data: { model: `Modelo ${i}`, value: i, segments: [i, i + 1], subscription: i + 2 }, source: { versionId: 'v1', documentId: 'doc0' } })) });
const incoming = [{ id: 'n1', data: { model: 'Otro', value: 12, segments: [2, 3], subscription: 5 }, documentId: 'doc1' }, { id: 'n2', data: { model: 'Nuevo', value: 15, segments: [4], subscription: 6 }, documentId: 'doc1' }];

test('parcial conserva seis planes y sus datos, sin mutar la historia', () => {
  const original = base(); const snapshot = structuredClone(original);
  const result = preparePriceListUpdate({ base: original, incoming, mode: 'partial', decisions: [{ action: 'replace', baseId: 'p0', incomingId: 'n1', confirmed: true }, { action: 'replace', baseId: 'p1', incomingId: 'n2', confirmed: true }] });
  assert.equal(result.items.length, 8); assert.deepEqual(original, snapshot);
  for (const item of snapshot.items.slice(2)) assert.deepEqual(result.items.find(next => next.id === item.id), item);
  assert.equal(result.changes.filter(change => change.approval === 'preserve').length, 6);
  assert.equal(result.changes.filter(change => change.approval === 'review').length, 2);
  assert.equal(result.items[0].source.documentId, 'doc1');
});
test('permite incorporación y retiro explícito con cualquier marca', () => {
  const result = preparePriceListUpdate({ base: { ...base(), brand: 'Otra marca' }, incoming: [incoming[0]], mode: 'partial', decisions: [{ action: 'add', incomingId: 'n1' }, { action: 'remove', baseId: 'p1' }] });
  assert.equal(result.items.length, 8); assert.ok(result.items.some(item => item.id === 'n1')); assert.ok(!result.items.some(item => item.id === 'p1'));
});
test('exige correspondencia confirmada y rechaza decisiones duplicadas', () => {
  assert.throws(() => preparePriceListUpdate({ base: base(), incoming: [incoming[0]], mode: 'partial', decisions: [{ action: 'replace', baseId: 'p0', incomingId: 'n1', confirmed: false }] }), /confirmación/);
  assert.throws(() => preparePriceListUpdate({ base: base(), incoming: [incoming[0]], mode: 'partial', decisions: [{ action: 'add', incomingId: 'n1' }, { action: 'add', incomingId: 'n1' }] }), /ambiguo/);
  assert.throws(() => preparePriceListUpdate({ base: base(), incoming: [{ ...incoming[0], id: 'p0' }], mode: 'partial', decisions: [{ action: 'add', incomingId: 'p0' }] }), /duplicados/);
});
test('reemplazo completo requiere confirmación y conserva solo lo seleccionado', () => {
  assert.throws(() => preparePriceListUpdate({ base: base(), incoming: [], mode: 'full', decisions: [] }), /confirmación/);
  const result = preparePriceListUpdate({ base: base(), incoming: [incoming[0]], mode: 'full', confirmFullReplacement: true, decisions: [{ action: 'keep', baseId: 'p4' }, { action: 'add', incomingId: 'n1' }] });
  assert.deepEqual(result.items.map(item => item.id), ['p4', 'n1']); assert.equal(result.changes.filter(c => c.action === 'removed').length, 7);
});
