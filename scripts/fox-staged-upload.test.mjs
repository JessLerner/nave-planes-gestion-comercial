
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import * as XLSX from 'xlsx';

const extension = new URL('../extension/fox-connector/', import.meta.url);
const read = name => readFileSync(new URL(name, extension), 'utf8');
const workbook = XLSX.utils.book_new();
const rows = Array.from({length: 201}, (_, index) => ({ID: `FOX-${index}`, Estado: 'Sin Gestión'}));
XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet([...rows, {ID:'FOX-0', Estado:'Cerrado'}]), 'Fox');
const base64 = XLSX.write(workbook,{bookType:'xls',type:'base64'});

function context(rejectBatch) {
  const sent = [];
  const vm = createContext({
    atob, File, crypto, TextDecoder, TextEncoder, Uint8Array, ArrayBuffer, DataView,
    foxConnectorRequest: async (_credential, {report}) => {
      sent.push(report);
      return report.batch === rejectBatch
        ? {success:false,message:'Lote rechazado'}
        : {success:true};
    },
  });
  runInContext(read('report-parser.js'),vm);
  const send = runInContext(read('sync-core.js')+'; sendFoxBatches',vm);
  return {sent, send};
}

for (const metadata of [
  {attemptId:'intento-manual',manual:true},
  {attemptId:'intento-programado',autoDay:'2026-12-29',slot:'14:30'},
]) {
  test(`Fox envía lotes y publica una vez (${metadata.attemptId})`,async () => {
    const {send,sent} = context(-1);
    assert.equal((await send('autorizado',{base64},metadata)).success,true);
    assert.deepEqual(sent.slice(0,3).map(request => request.leads.length),[100,100,1]);
    assert.equal(sent[0].leads.find(lead => lead.leadId === 'FOX-0').status,'Cerrado');
    assert.equal(sent[3].action,'publish');
    assert.equal(sent[3].rows,201);
    assert.equal(sent[3].batches,3);
    assert.equal(sent[3].manual,metadata.manual);
    assert.equal(sent[3].slot,metadata.slot);
    assert.ok(sent.every(request => !('base64' in request)));
  });
}

test('Fox no publica si falla un lote', async () => {
  const {send,sent} = context(1);
  assert.equal((await send('autorizado',{base64},{attemptId:'incompleto'})).success,false);
  assert.deepEqual(sent.map(request => request.action),['batch','batch']);
});
