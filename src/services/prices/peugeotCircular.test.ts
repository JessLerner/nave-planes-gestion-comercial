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
