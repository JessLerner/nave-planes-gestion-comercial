import assert from 'node:assert/strict';
import test from 'node:test';
import { priceSheetFingerprint } from '../../api/price-sheet-sync';
import { parsePriceSheet } from '../services/prices/monthlyPriceSheet';

const rows = (name = 'Modelo Á', amount: string | number = 100000) => [
  ['DICIEMBRE 2026'],
  ['CÓDIGO','MODELO','TIPO','CUOTAS','VALOR BÁSICO','CUOTA PURA','CUOTA 1','NORMAL 1 PAGO','NORMAL 3 PAGO','ULTRA','CUOTAS'],
  ['','','','','','','','','','','2 A 84'],
  ['F1',name,'80/20',84,amount,1000,800,300,400,500,1200],
];
const fingerprint = (name?: string, amount?: string | number, book = 'Lista', tab = 'FIAT') =>
  priceSheetFingerprint(parsePriceSheet(rows(name,amount)),book,tab);
test('nombre comercial, título de hoja o pestaña cambian la huella', () => {
  assert.notEqual(fingerprint(),fingerprint('Modelo A'));
  assert.notEqual(fingerprint(),fingerprint('Modelo Á '));
  assert.notEqual(fingerprint(),fingerprint(undefined,undefined,'LISTA'));
  assert.notEqual(fingerprint(),fingerprint(undefined,undefined,'Lista','Fiat'));
});
test('importe distinto cambia la huella y datos idénticos la conservan', () => {
  assert.notEqual(fingerprint(),fingerprint(undefined,100001));
  assert.equal(fingerprint(),fingerprint('Modelo Á',100000));
  assert.equal(fingerprint(),fingerprint('Modelo Á','100.000,00'));
});
