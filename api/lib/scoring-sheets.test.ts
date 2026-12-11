import assert from 'node:assert/strict';
import test from 'node:test';
import { scoringRows } from './scoring-sheets.ts';

test('preserves the visible SX and literal state without returning source data', () => {
  assert.deepEqual(scoringRows('fiat', '2026-12', 42, [
    ['ESTADO', 'CLIENTE', ' SX '], ['VENCIDA ', 'Dato sintético', ' 0012 '],
  ]), [{ id: 'fiat:42:2', brand: 'fiat', subscription_number: '0012', observed_category: 'VENCIDA ', period: '2026-12' }]);
});

test('rejects missing or ambiguous headings and does not invent an SX', () => {
  assert.throws(() => scoringRows('fiat', '2026-12', 42, [['SX', 'ESTADO', 'ESTADO']]));
  assert.throws(() => scoringRows('fiat', '2026-12', 42, [['SX', 'CATEGORIA']]));
  assert.deepEqual(scoringRows('fiat', '2026-12', 42, [['SX', 'ESTADO'], ['', 'PENDIENTE']]), []);
});
