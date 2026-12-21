import assert from 'node:assert/strict';
import test from 'node:test';
import XLSX from 'xlsx-js-style';
import { buildPriceListWorkbook, priceListRows, printPriceListPdf } from './priceListExport';
import type { PriceListItemView } from './priceListsApi';

test('la impresión comercial distingue suscripciones no informadas de importes cero', () => {
  const historical: PriceListItemView = {
    id: 'history', price_list_version_id: 'legacy', model: 'Plan histórico',
    plan_type: '70/30', total_installments: 84, basic_value: 100, pure_installment: 25,
    delivery_terms: null, cuota_1_value: 123456, normal_1: null, normal_3: null, ultra: null,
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
    assert.match(html, /Plan nuevo[^]*?\$\s*0,00</);
    assert.doesNotMatch(html, /Cuota 1<|123\.?456/);
  } finally {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
test('XLSX y tabla respetan los encabezados oficiales aun cuando el plan termina antes', () => {
  const item: PriceListItemView = {
    first_header:'Cuota 1 / Sellado',id:'a',price_list_version_id:'fixture',model:'Modelo sintético',plan_type:'80/20',total_installments:120,
    basic_value:1234.56,pure_installment:25,delivery_terms:null,cuota_1_value:947841.36,
  };
  const options = {
    brand:'Peugeot',effectiveDate:'2026-12-01',includeCuota1:false,
    items:[item,{...item,id:'b',total_installments:72}],
    segments:[
      {price_list_item_id:'a',installment_from:21,installment_to:84,total_value:84.25,sort_order:0,source_label:'21-84'},
      {price_list_item_id:'a',installment_from:85,installment_to:120,total_value:85.25,sort_order:1,source_label:'85-120'},
      {price_list_item_id:'b',installment_from:21,installment_to:72,total_value:72.25,sort_order:0,source_label:'21-84'},
    ],
  };
  const report=priceListRows(options);
  assert.deepEqual(report.headers.filter(header=>header.startsWith('Cuotas ')),['Cuotas 21 a 84','Cuotas 85 a 120']);
  const column84=report.headers.indexOf('Cuotas 21 a 84');
  assert.deepEqual(report.values[1].slice(column84,column84+2),[72.25,null]);
  const book=buildPriceListWorkbook(options);
  const bytes=XLSX.write(book,{type:'array',bookType:'xlsx'});
  const read=XLSX.read(bytes,{type:'array'});
  const rows=XLSX.utils.sheet_to_json<unknown[]>(read.Sheets[read.SheetNames[0]],{header:1});
  assert.deepEqual(rows[1],report.headers);
  assert.deepEqual(rows[2].slice(column84,column84+2),[84.25,85.25]);
  assert.doesNotMatch(JSON.stringify(rows),/Cuota 1|947841\.36/);
  assert.equal(priceListRows({...options,includeCuota1:true}).headers[5],'Cuota 1 / Sellado');
  assert.equal(priceListRows({...options,includeCuota1:true}).values[0][5],947841.36);
});
