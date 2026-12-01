import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePeugeotCircular } from './peugeotCircular';

test('extrae un bloque Peugeot con tramos sin inventar precio ni sellado', () => {
  const result = parsePeugeotCircular([{ pageNumber: 2, text: `DETALLE PLANES MODELO 208 Allure MT PRECIO MODELO $ 44.690.000 TIPO PLAN 80 / 20 CANTIDAD DE CUOTAS 84 ADJUDICACIÓN PACTADA CTA 2, 6, 9 y 12 SELLADO PRORRATEADO CTA 2 A 13` }, { pageNumber: 4, text: `PLAN PLUS 80 / 20 84 CUOTAS 208 Allure MT $ 395.178
1 2 a 12 13 a 18 19 20 a 24 25 a 72 73 a 84 Alícuota $ 425.628
Total de Cuota $ 395.178 $ 505.985 $ 548.893 $ 591.800 $ 516.088 $ 542.905 $ 516.088` }]);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].model, '208 Allure MT');
  assert.equal(result.items[0].planType, '80/20');
  assert.equal(result.items[0].totalInstallments, 84);
  assert.equal(result.items[0].cuota1Value, 395178);
  assert.deepEqual(result.items[0].segments, [{ from: 2, to: 12, quotaValue: 505985 }, { from: 13, to: 18, quotaValue: 548893 }, { from: 19, to: 19, quotaValue: 591800 }, { from: 20, to: 24, quotaValue: 516088 }, { from: 25, to: 72, quotaValue: 542905 }, { from: 73, to: 84, quotaValue: 516088 }]);
  assert.equal(result.items[0].basicValue, 44690000);
  assert.equal(result.items[0].upfrontStampValue, 0);
  assert.match(result.items[0].deliveryTerms || '', /Adjudicación pactada/);
});

test('rechaza datos que no permiten armar un borrador verificable', () => {
  const result = parsePeugeotCircular([{ pageNumber: 4, text: 'PLAN PLUS 80/20 208 Allure MT Total de Cuota $ 395.178' }]);
  assert.equal(result.items.length, 0);
  assert.match(result.warnings.join(' '), /no se pudo|No se reconocieron/i);
});

test('separa planes con el mismo modelo y conserva centavos y sellado oficial', () => {
  const result = parsePeugeotCircular([
    { pageNumber: 1, text: 'Fecha de emisión: 16/11/2026. DETALLE PLANES MODELO EASY 208 Like MT PRECIO MODELO $ 22.345.678,42 TIPO PLAN 70/30 CANTIDAD DE CUOTAS 120 BENEFICIO x MODELO PLUS 208 Like MT PRECIO MODELO $ 24.345.678,53 TIPO PLAN 80/20 CANTIDAD DE CUOTAS 84' },
    { pageNumber: 2, text: 'PLAN EASY 70/30 120 CUOTAS 208 Like MT $ 395.178,10 1 2 a 120 Alícuota $ 425.628,30 ARANCEL $ 10 SELLADO $ 0 $ 25,10 TOTAL DE CUOTA $ 395.178,10 $ 505.985,25' },
    { pageNumber: 3, text: 'PLAN PLUS 80/20 84 CUOTAS 208 Like MT $ 395.178 1 2 a 84 Alícuota $ 425.628 TOTAL DE CUOTA $ 395.178 $ 585.000,50' },
  ]);
  assert.equal(result.issuedOn, '2026-11-16');
  assert.deepEqual(result.items.map(item => [item.planIdentity, item.model, item.planType, item.basicValue]), [
    ['EASY', '208 Like MT', '70/30', 22345678.42], ['PLUS', '208 Like MT', '80/20', 24345678.53],
  ]);
  assert.deepEqual(result.items[0].segments, [{ from: 2, to: 120, quotaValue: 505960.15, stampValue: 25.10 }]);
  assert.deepEqual(result.items[1].segments, [{ from: 2, to: 84, quotaValue: 585000.50 }]);
});

test('un resumen compartido sin identidad ni otro dato discriminante queda a revisión', () => {
  const result = parsePeugeotCircular([
    { pageNumber: 1, text: 'DETALLE PLANES MODELO 208 Like MT PRECIO MODELO $ 22.345.678 TIPO PLAN 80/20 CANTIDAD DE CUOTAS 84' },
    ...['EASY', 'PLUS'].map((identity, index) => ({
      pageNumber: index + 2, text: 'PLAN ' + identity + ' 80/20 84 CUOTAS 208 Like MT $ 395.178 1 2 a 84 Alícuota $ 425.628 TOTAL DE CUOTA $ 395.178 $ 585.000',
    })),
  ]);
  assert.deepEqual(result.items.map(item => item.basicValue), [0, 0]);
  assert.match(result.warnings.join(' '), /ambiguo/);
});

test('tolera etiquetas unidas por OCR y deja el sellado ilegible sin confirmar', () => {
  const result = parsePeugeotCircular([
    { pageNumber: 1, text: 'Fecha de emisión: 15/01/2027 DETALLEPLANES MODELO PLAN PLUS 208 Like MT PRECIOMODELO $ 22.345.678,42 TIPOPLAN 80/20 CANTIDADDECUOTAS 84' },
    { pageNumber: 2, text: 'PLAN PLUS 80/20 84 CUOTAS 208 Like MT $ 395.178,10 1 2a12 13a84 Alí cuota $ 425.628,30 ARANCEL $10 SELLADO $0 $25,310 $0 TOTALDE CUOTA $395.178,10 $505.985,25 $500.000,50' },
  ]);
  assert.equal(result.issuedOn, '2027-01-15');
  assert.equal(result.items[0].basicValue, 22345678.42);
  assert.equal(result.items[0].segments[0].quotaValue, 505985.25);
  assert.equal(result.items[0].segments[0].stampValue, undefined);
  assert.match(result.items[0].reviewNotes.join(' '), /sellado por tramo sin desglose/i);
});
