import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const code = ['period','sync-core','background'].map(name =>
  readFileSync('extension/fox-connector/'+name+'.js','utf8')).join('\n');

for (const found of [true,false]) test('reinicio ART tras confirmación, corte anterior visible='+found,async()=>{
  let now=Date.parse('2026-12-01T02:59:55Z'); // 30/11 23:59:55 ART
  const state={auto:true,time:'08:00',periodMode:'current-month',nextScheduledAt:now};
  const sends=[], checks=[];
  let snapshot, listener;
  class Clock extends Date {
    constructor(...args){super(...(args.length?args:[now]));}
    static now(){return now;}
  }
  const event={addListener(){}};
  const chrome={
    runtime:{getManifest:()=>({version:'0.2.2'}),onInstalled:event,onStartup:event,onMessage:event},
    notifications:{create:async()=>{}}, alarms:{create:async()=>{},onAlarm:event},
    storage:{local:{
      get:async keys=>Object.fromEntries(keys.map(k=>[k,state[k]])),
      set:async patch=>{
        Object.assign(state,structuredClone(patch));
        // Capturar exactamente el estado durable antes de la siguiente operación.
        if (patch.lastSuccess && !snapshot) snapshot=structuredClone(state);
      },
      remove:async key=>{delete state[key];},
    }},
    tabs:{query:async()=>[{id:1,url:'https://foxcrm.net/app/reporte_cartera_leads.php'}],
      onUpdated:{addListener:fn=>{listener=fn;},removeListener(){}},
      reload:async()=>listener(1,{status:'complete'}),
      sendMessage:async()=>({ready:true,report:{base64:'Zm94'},extractedAt:new Clock().toISOString()})},
  };
  const boot=()=>runInNewContext(code+';({recover,runScheduled})',{
    importScripts(){},chrome,Date:Clock,URL,setTimeout,clearTimeout,
    hasNaveConnection:()=>true,checkNaveSession:async()=>({ready:true,autoDaySupported:true}),
    crypto:{randomUUID:()=> '0baf2307-2318-4e94-8a86-b921e3ebd5c1'},
    foxConnectorRequest:async (_credential,{report}={})=>{
      if (!report) return {success:true};
      sends.push(report.periodStart);
      return {success:true,stored:1,runId:'run-'+sends.length};
    },
    checkPersistedReport:async attempt=>{
      checks.push(attempt.periodStart);
      return {found,stored:1,importedAt:'2026-12-01T02:59:56Z'};
    },
  });
  await boot().runScheduled();
  assert.equal(snapshot.lastSuccess.runId,'run-1');
  const original=snapshot.automaticHistory.first;
  for(const key of Object.keys(state)) delete state[key];
  Object.assign(state,structuredClone(snapshot));
  now=Date.parse('2026-12-01T11:00:00Z');
  const restarted=boot();
  await restarted.recover();
  const firstRecovery={run:state.lastSuccess.runId, pending:state.pendingScheduledDay};
  now+=15*60*1000;
  await restarted.recover();
  assert.deepEqual({firstRecovery,sends,checks},{
    firstRecovery:{run:'run-2',pending:null},sends:['2026-11-01','2026-12-01'],checks:[],
  });
  assert.deepEqual(state.automaticHistory.first,original);
  assert.equal(state.automaticHistory.last.start,'2026-12-01');
  assert.equal(state.lastScheduledSuccess,'2026-12-01');
  assert.ok(!state.pendingImport);
});