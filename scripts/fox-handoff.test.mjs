import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const code=['period','sync-core','background'].map(n=>readFileSync('extension/fox-connector/'+n+'.js','utf8')).join('\n');
test('ART: arranque tardío, pestañas faltantes y confirmación por otro dispositivo',async()=>{
  const state={auto:true,time:'08:00',periodMode:'current-month',pendingScheduledDay:'2026-12-18'};
  const opened=[],sent=[];
  let now=Date.parse('2026-12-19T10:59:59Z'),loaded;
  class Clock extends Date {
    constructor(...args){super(...(args.length?args:[now]));}
    static now(){return now;}
  }
  const event={addListener(){}};
  const chrome={runtime:{onStartup:event,onMessage:event,onInstalled:event,getManifest:()=>({version:'0.2.4'})},
    alarms:{onAlarm:event,create:async()=>{}}, notifications:{create:async()=>{}},
    storage:{local:{get:async()=>({...state}),set:async patch=>Object.assign(state,patch),remove:async k=>delete state[k]}},
    tabs:{query:async()=>[],create:async opt=>{opened.push(opt);return {id:opened.length,...opt};},
      onUpdated:{addListener:fn=>loaded=fn,removeListener(){}}, reload:async id=>loaded(id,{status:'complete'}),
      sendMessage:async()=>({ready:true,report:{base64:'Zm94'},extractedAt:new Clock().toISOString()})}};
  const api=runInNewContext(code+';({recover})',{chrome,URL,Date:Clock,importScripts(){},
    setTimeout:(fn,delay)=>delay===500?queueMicrotask(fn):setTimeout(fn,delay),clearTimeout,
    hasNaveConnection:()=>opened.length>0,checkNaveSession:async()=>({ready:true,autoDaySupported:true}),
    sendNaveReport:async body=>{sent.push(body);return {success:true,alreadyCovered:true,stored:2,runId:'original'};}});
  await api.recover();
  assert.equal(opened.length,0);
  now+=600000;
  await api.recover();await api.recover();
  assert.equal(opened.length,2);
  assert.ok(opened.every(t=>!t.active));
  assert.equal(sent.length,1);
  assert.equal(sent[0].autoDay,'2026-12-19');
  assert.equal(state.lastSuccess.mode,'covered');
  assert.equal(state.lastSuccess.runId,'original');
  assert.equal(state.automaticHistory,undefined);
  assert.equal(state.pendingScheduledDay,null);
});

test('agenda recibida: sólo preferencias, sin datos ni activación de un período personalizado',async()=>{
  const state={periodMode:'custom',auto:false};
  const event={addListener(){}};
  const chrome={runtime:{onStartup:event,onMessage:event,onInstalled:event},alarms:{onAlarm:event},
    storage:{local:{get:async()=>({...state}),set:async p=>Object.assign(state,p)}}};
  const apply=runInNewContext(code+';useSharedAgenda',{chrome,importScripts(){}});
  const prefs={auto:true,time:'08:00',periodMode:'current-month',runId:'ignored'};
  assert.equal(await apply(prefs),false);
  assert.equal(state.auto,false);
  delete state.periodMode;
  assert.equal(await apply({...prefs,time:'07:59'}),false);
  assert.equal(await apply(prefs),true);
  assert.deepEqual(state,{time:'08:00',auto:true,periodMode:'current-month'});
});
