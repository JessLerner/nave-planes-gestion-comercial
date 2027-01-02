import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import * as XLSX from 'xlsx';
import {encodePriceWorkbook,readVerifiedPriceWorkbook} from '../../api/price-sheet-workbook';
import {readPriceHistoryBackup} from '../../api/price-sheet-confirm';
import {parsePriceSheet} from '../services/prices/monthlyPriceSheet';

const versionId='00000000-0000-4000-8000-000000000001', period='2026-12';
const source=parsePriceSheet([
  ['DICIEMBRE 2026'],
  ['CÓDIGO','MODELO','TIPO','CUOTAS','VALOR BÁSICO','CUOTA PURA','CUOTA 1','NORMAL 1','NORMAL 3','ULTRA','ENTREGA','TRAMO 1','TRAMO 2'],
  ['','','','','','','SELLADO','','','','','2 A 84','85 A 120'],
  ['001','Modelo ñ','80/20',120,'$ 100.000,05',1000.03,800.01,0,400,0,null,1200.15,900.82],
]);
const snapshot={source,sheetTitle:"Listas de diciembre · Ñ",tabTitle:"Jeep d'enero"};
const hash=(data:Uint8Array|string)=>createHash('sha256').update(data).digest('hex');
const expected={versionId,period,snapshotHash:hash(JSON.stringify(snapshot))};
const bytes=encodePriceWorkbook(versionId,period,snapshot);
const rewrite=(modify:(book:XLSX.WorkBook)=>void) => {
  const book=XLSX.read(bytes,{type:'array'});
  modify(book);
  return Uint8Array.from(XLSX.write(book,{type:'buffer',bookType:'xlsx'}));
};

test('XLSX reconstituye título, período e identidad y distingue cero de vacío',()=>{
  const restored=readVerifiedPriceWorkbook(bytes,expected);
  assert.deepEqual(restored,snapshot);
  assert.equal(hash(encodePriceWorkbook(versionId,period,snapshot)),hash(bytes));
  assert.equal(restored.source.items[0].sourceCode,'001');
  assert.equal(restored.source.items[0].normal1,0);
  assert.equal(restored.source.items[0].deliveryTerms,null);
  assert.equal(restored.source.items[0].basicValue,100000.05);
  assert.equal(restored.source.items[0].segments[0].to,84);
  assert.equal(restored.source.items[0].segments[1].from,85);
});

test('XLSX rechaza truncamiento, fórmulas, ceros borrados y cambio de identidad',()=>{
  assert.throws(()=>readVerifiedPriceWorkbook(bytes.subarray(0,80),expected));
  assert.throws(()=>readVerifiedPriceWorkbook(rewrite(book=>delete book.Sheets.Planes.H2),expected),/huella/);
  assert.throws(()=>readVerifiedPriceWorkbook(rewrite(book=>{book.Sheets.Planes.H2.f='1+1';}),expected),/fórmulas/);
  assert.throws(()=>readVerifiedPriceWorkbook(rewrite(book=>{delete book.Sheets.Tramos;book.SheetNames.pop();}),expected),/Pestañas/);
  assert.throws(()=>readVerifiedPriceWorkbook(rewrite(book=>{book.Sheets.Tramos['!ref']='A1:E2';}),expected),/huella/);
  assert.throws(()=>readVerifiedPriceWorkbook(rewrite(book=>{book.Sheets.Metadatos.E2.v='Otra';}),expected),/huella/);
  assert.throws(()=>readVerifiedPriceWorkbook(bytes,{...expected,period:'2027-01'}),/período/);
});

test('Historial verifica bytes del XLSX y conserva la lectura del JSON antiguo',async()=>{
  const json=Buffer.from(JSON.stringify(snapshot));
  const prefix='2026/12/'+versionId;
  const destination={read:async(key:string)=>key.endsWith('.xlsx')?bytes:json,createIfAbsent:async()=>{}};
  assert.deepEqual(await readPriceHistoryBackup(destination,{...expected,key:prefix+'.xlsx',digest:hash(bytes)},period),snapshot);
  assert.deepEqual(await readPriceHistoryBackup(destination,{...expected,key:prefix+'.json',digest:hash(json)},period),JSON.parse(json.toString()));
  await assert.rejects(readPriceHistoryBackup(destination,{...expected,key:prefix+'.xlsx',digest:'0'.repeat(64)},period),/verificar/);
});
