import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePriceSheet } from './monthlyPriceSheet';

const headers = ['CÓDIGO','MODELO','TIPO','CUOTAS','VALOR BÁSICO','CTA PURA','CUOTA 1','NORMAL  1 PAGO','NORMAL 3 PAGO','ULTRA','CUOTAS','','',''];
const ranges = ['', '', '', '', '', '', '', '', '', '', '2 A 12','13 A 20','21 A 84','85 A 120'];
const rows = [
  ['DICIEMBRE 2026'], headers, ranges,
  ['A','Modelo compartido','80/20',120,'$ 1.250.000,50',1200,700,300,400,500,900,1000,1100,1200],
  ['A','Modelo compartido',100,84,1000000,1000,500,200,300,400,800,900,1000,'-'],
];

test('importa centavos y conserva las fronteras 84/85 y las variantes por plan', () => {
  const result = parsePriceSheet(rows);
  assert.equal(result.effectiveDate,'2026-12-01');
  assert.equal(result.items[0].basicValue,1250000.5);
  assert.equal(result.items[0].cuota1Value,700);
  assert.deepEqual(result.items[0].segments.slice(-2), [{from:21,to:84,quotaValue:1100,sourceLabel:"21-84"},{from:85,to:120,quotaValue:1200,sourceLabel:"85-120"}]);
  assert.deepEqual(result.items[1].segments.at(-1),{from:21,to:84,quotaValue:1000,sourceLabel:"21-84"});
  assert.equal(result.items[1].planType,'100%');
  assert.notEqual(result.items[0].sourceKey,result.items[1].sourceKey);
});

test('rechaza tramos solapados, valores dudosos y filas duplicadas', () => {
  const overlapping = structuredClone(rows);
  overlapping[2][13]='84 A 120';
  assert.throws(()=>parsePriceSheet(overlapping),/solapamientos/);
  const missing = structuredClone(rows);
  missing[3][6]='#REF!';
  assert.throws(()=>parsePriceSheet(missing),/CUOTA 1/);
  assert.throws(()=>parsePriceSheet([...rows, rows[3]]),/código/);
});

test('conserva el encabezado de sellado sin duplicar ni modificar Cuota 1', () => {
  const sheet = structuredClone(rows);
  sheet[2][6] = 'SELLADO';
  const result = parsePriceSheet(sheet);
  assert.equal(result.firstHeader, 'Cuota 1 / Sellado');
  assert.deepEqual(result.items, parsePriceSheet(rows).items);
});
