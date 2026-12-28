import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = file => readFileSync('extension/fox-connector/' + file, 'utf8');
test('historial local en confirmación directa, recuperación y popup', async () => {
  const state = {auto:true};
  let loaded, changed;
  const period = {start:'2026-12-01',end:'2026-12-31'};
  const day = '2026-12-05';
  const chrome = {
    storage:{local:{
      get:async keys=>Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(k=>[k,state[k]])),
      set:async patch=>{ Object.assign(state,structuredClone(patch)); },
      remove:async key=>{delete state[key];},
    },onChanged:{addListener:fn=>{changed=fn;}}},
    runtime:{getManifest:()=>({version:'0.2.0'}),sendMessage:async()=>({allowed:true})},
    alarms:{get:async()=>null},
    tabs:{query:async()=>[{id:1,url:'https://foxcrm.net/app/reporte_cartera_leads.php'}],
      onUpdated:{addListener:fn=>{loaded=fn;},removeListener:()=>{}},
      reload:async()=>loaded(1,{status:'complete'}),
      sendMessage:async()=>({ready:true,report:{base64:'Zm94'},extractedAt:day+'T11:00:00Z'})},
  };
  const context={chrome,URL,setTimeout,clearTimeout,foxPeriod:()=>period,argentinaDay:()=>day,
    hasNaveConnection:()=>true,checkNaveSession:async()=>({ready:true,autoDaySupported:true}),
    crypto:{randomUUID:()=> '0baf2307-2318-4e94-8a86-b921e3ebd5c1'},
    foxConnectorRequest:async()=>({success:true,stored:1,runId:'synthetic'}),
    checkPersistedReport:async()=>({found:true,stored:1,importedAt:'2026-12-06T11:00:30Z'})};
  const api=runInNewContext(source('sync-core.js')+';({syncFoxNow,resolvePendingImport})',context);
  assert.equal((await api.syncFoxNow('scheduled',day)).success,true);
  const first=state.automaticHistory.first;
  assert.deepEqual(first,state.automaticHistory.last);
  assert.equal(first.version,'0.2.0');
  assert.deepEqual(Object.keys(first).sort(),['confirmedAt','end','extractedAt','start','version']);
  const pending={mode:'scheduled',scheduledDay:'2026-12-06',periodStart:period.start,
    periodEnd:period.end,extractedAt:'2026-12-06T11:00:00Z'};
  async function recover(attempt) {
    state.pendingImport={...attempt,confirmationProtocol:2};
    assert.equal((await api.resolvePendingImport()).success,true);
  }
  await recover(pending);
  const saved=structuredClone(state.automaticHistory);
  assert.deepEqual(saved.first,first);
  assert.equal(saved.last.version,null);
  assert.equal(saved.last.confirmedAt,'2026-12-06T11:00:30.000Z');
  await recover({...pending,connectorVersion:'9.9.9'});
  await recover({...pending,mode:'manual',extractedAt:'2026-12-07T11:00:00Z'});
  assert.deepEqual(state.automaticHistory,saved);
  const elements=Object.fromEntries([...source('popup.html').matchAll(/id="([^"]+)"/g)]
    .map(([,id])=>[id,{addEventListener(){}}]));
  runInNewContext(source('direct-import.js') + '\n' + source('popup.js'),{chrome,document:{getElementById:id=>elements[id]},
    FOX_TIME_ZONE:'America/Argentina/Buenos_Aires',foxPeriod:()=>period});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(elements['first-auto'].textContent,/v0\.2\.0/);
  assert.match(elements['last-auto'].textContent,/8:00:30.*ART.*desconocida.*2026-12-01 al 2026-12-31/);
  changed({automaticHistory:{newValue:undefined}},'local');
  assert.match(elements['last-auto'].textContent,/Sin confirmación/);
});