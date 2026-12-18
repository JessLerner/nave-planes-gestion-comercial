import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const code = ['period','sync-core'].map(name =>
  readFileSync('extension/fox-connector/'+name+'.js','utf8')).join('\n');
function fixture() {
  const period = {start:'2026-11-01',end:'2026-11-30'};
  const last = {...period,version:'0.2.2',extractedAt:'2026-12-01T02:59:50.000Z',
    confirmedAt:'2026-12-01T02:59:55.000Z'};
  return {
    auto:true,time:'08:00',periodMode:'current-month',pendingScheduledDay:'2026-12-01',
    nextScheduledAt:Date.parse('2026-12-01T11:15:00Z'),lastScheduledSuccess:'2026-11-30',
    pendingImport:{mode:'scheduled',scheduledDay:'2026-11-30',periodStart:period.start,
      periodEnd:period.end,reportMode:'official_month',extractedAt:last.extractedAt,connectorVersion:last.version},
    lastSuccess:{mode:'scheduled',period,runId:'synthetic-id',stored:7,at:last.confirmedAt},
    automaticHistory:{first:{...last},last},
  };
}

async function verify(state) {
  const expected=structuredClone(state);

  const calls=[];
  const local={
    get:async keys=>Object.fromEntries(keys.map(key=>[key,structuredClone(state[key])])),
    remove:async key=>{calls.push(key);delete state[key];},
    set:async()=>calls.push('unexpected write'),
  };
  class Clock extends Date {static now(){return Date.parse('2026-12-01T11:00:00Z');}}
  const fail=()=>{throw Error('No debe consultar ni enviar');};
  const resolve=runInNewContext(code+';resolvePendingImport',{chrome:{storage:{local}},Date:Clock,
    hasNaveConnection:fail,checkPersistedReport:fail,sendNaveReport:fail});
  const result=await resolve();
  assert.equal(result.success,false);
  assert.deepEqual(calls,[]);
  assert.deepEqual(state,expected);
  assert.match(result.message,/Se conserva el pendiente.*Administración/);
}

test('coincidencia aparente conserva pendiente, recibo, historial y agenda',async()=>{
  await verify(fixture());
});
test('perfiles mezclados con idénticos metadatos no acreditan la corrida',async()=>{
  const a=fixture(), b=fixture();
  b.lastSuccess.runId='synthetic-other';
  b.pendingImport=structuredClone(a.pendingImport);
  await verify(b);
  delete b.pendingImport.connectorVersion;
  delete b.pendingImport.reportMode;
  delete b.pendingImport.scheduledDay;
  await verify(b);
});
test('heredado ambiguo sin ID o historial permanece pendiente',async()=>{
  const a=fixture(); delete a.lastSuccess.runId; await verify(a);
  const b=fixture(); delete b.automaticHistory; await verify(b);
  const c=fixture(); delete c.pendingImport.connectorVersion; delete c.lastScheduledSuccess; await verify(c);
});
test('intento posterior distinto no hereda confirmación del mismo mes',async()=>{
  const state=fixture();
  state.pendingImport.extractedAt='2026-12-01T02:59:58.000Z';
  await verify(state);
});