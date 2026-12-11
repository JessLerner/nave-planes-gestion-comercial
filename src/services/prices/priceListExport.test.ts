import assert from 'node:assert/strict';
import test from 'node:test';
import { printPriceListPdf } from './priceListExport';
import type { PriceListItemView } from './priceListsApi';

test('la impresión comercial distingue suscripciones no informadas de importes cero', () => {
  const historical: PriceListItemView = {
    id: 'history', price_list_version_id: 'legacy', model: 'Plan histórico',
    plan_type: '70/30', total_installments: 84, basic_value: 100, pure_installment: 25,
    delivery_terms: null, cuota_1_value: 123456, normal_1: null, normal_3: null, ultra: null,
    subscription_value: 0,
  };
  let html = '';
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { open: () => ({ document: { write: (content: string) => { html = content; }, close() {} } }) },
  });
  try {
    printPriceListPdf({
      brand: 'Peugeot', effectiveDate: '2026-11-01', includeCuota1: false, segments: [],
      items: [historical, { ...historical, id: 'new', model: 'Plan nuevo', normal_1: 0, normal_3: 30, ultra: 40 }],
    });
    assert.equal(html.match(/No informado en esta versión/g)?.length, 3);
    assert.match(html, /Plan nuevo[^]*?\$\s*0</);
    assert.doesNotMatch(html, /Cuota 1<|123\.?456/);
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
