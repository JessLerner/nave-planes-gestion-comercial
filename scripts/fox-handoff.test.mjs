import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const code=['period','sync-core','background'].map(n=>readFileSync('extension/fox-connector/'+n+'.js','utf8')).join('\n');
test('ART: arranque tardío, pestañas faltantes y confirmación por otro dispositivo',async()=>{
  const state={auto:true,time:'00:39',periodMode:'current-month',pendingImport:{confirmationProtocol:2,scheduledDay:'2026-12-18'}};
  const opened=[],sent=[];
  let now=Date.parse('2026-12-19T11:59:59Z'),loaded;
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
    crypto:{randomUUID:()=> '0baf2307-2318-4e94-8a86-b921e3ebd5c1'},
    checkNaveSession:async()=>{throw Error('No debe depender de NAVE.Plan');},
    foxConnectorRequest:async (_credential,{report}={})=>{
      if (!report) return {success:true};
      sent.push(report);
      return {success:true,alreadyCovered:true,stored:2,runId:'original'};
    }});
  await api.recover();
  assert.equal(opened.length,0);
  now+=600000;
  await api.recover();await api.recover();
  assert.equal(opened.length,1);
  assert.ok(opened.every(t=>!t.active));
  assert.equal(sent.length,1);
  assert.equal(sent[0].autoDay,'2026-12-19');
  assert.equal(sent[0].slot,'09:00');
  assert.equal(state.unconfirmedImports.length,1);
  now=Date.parse('2026-12-19T12:30:00Z');
  await api.recover();
  assert.equal(sent.length,2);
  assert.equal(sent[1].slot,'09:30');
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
  assert.equal(await apply({...prefs,time:'24:00'}),false);
  assert.equal(await apply({...prefs,time:'00:39'}),true);
  assert.deepEqual(state,{time:'00:39',auto:true,periodMode:'current-month'});
});

test('se reutiliza Fox y se recarga el reporte existente sin crear pestañas', async () => {
  const seen = [];
  const event = {addListener(){}};
  const chrome = {
    runtime:{onStartup:event,onMessage:event,onInstalled:event}, alarms:{onAlarm:event},
    storage:{local:{get:async()=>({reportTabId:2}),set:async()=>{}}},
    tabs:{update:async (id,options)=>seen.push(['navigate',id,options.url]),create:async()=>assert.fail('Pestaña duplicada')},
  };
  const prepare = runInNewContext(code+
    ';reloadFoxTab=async id=>seen.push(["reload",id]);prepareScheduledFoxTab',
    {chrome,URL,seen,importScripts(){}});
  const login = {id:4,url:'https://foxcrm.net/app/login.php'};
  const dashboard = {id:2,url:'https://foxcrm.net/app/inicio.php'};
  const report = {id:3,url:'https://foxcrm.net/app/reporte_cartera_leads.php',active:true};
  assert.equal(await prepare([dashboard,report,login],'2026-12-19'),3);
  assert.equal(await prepare([dashboard,login],'2026-12-19'),2);
  assert.equal(await prepare([login],'2026-12-19'),null);
  assert.deepEqual(JSON.parse(JSON.stringify(seen)),[['reload',3],['navigate',2,report.url]]);
});
