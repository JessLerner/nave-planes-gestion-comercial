import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync('extension/fox-connector/sync-core.js', 'utf8');
const settings = {start:'2026-11-01',end:'2026-11-30'};

test('sesiones vencidas impiden captura y transferencia', async () => {
  let captures = 0, sends = 0, foxReady = false, naveReady = true;
  const chrome = {storage:{local:{get:async()=>settings}},tabs:{query:async()=>[{id:1,url:'https://foxcrm.net/app/reporte_cartera_leads.php'}],sendMessage:async(_id:number,m:any)=>{if(m.type==='inspect-fox-report') return {ready:foxReady}; captures++;}}};
  const api = runInNewContext(`${source}; ({syncFoxNow})`, {chrome,URL,Date,setTimeout,clearTimeout,foxPeriod:(s:any)=>({start:s.start,end:s.end}),hasNaveConnection:()=>true,checkNaveSession:async()=>({ready:naveReady}),sendNaveReport:async()=>{sends++;}});
  assert.match((await api.syncFoxNow('scheduled','2026-11-30')).message,/Fox/);
  foxReady = true; naveReady = false;
  assert.match((await api.syncFoxNow('scheduled','2026-11-30')).message,/NAVE.Plan/);
  assert.equal(captures,0); assert.equal(sends,0);
});

test('resultado incierto no permite nuevo envío; sólo se libera al comprobar el corte persistido', async () => {
  let pending:any = {confirmationProtocol:2,periodStart:'2026-11-01',periodEnd:'2026-11-30',extractedAt:'2026-11-30T06:07:03.817Z',scheduledDay:'2026-11-30'};
  let verified = false, removed = false, writes:any;
  const chrome = {storage:{local:{get:async()=>({...settings,pendingImport:pending}),set:async(value:any)=>{writes=value;},remove:async()=>{removed=true;pending=undefined;}}}};
  const api = runInNewContext(`${source}; ({syncFoxNow,resolvePendingImport})`, {chrome,URL,Date,setTimeout,clearTimeout,foxPeriod:(s:any)=>({start:s.start,end:s.end}),hasNaveConnection:()=>true,checkNaveSession:async()=>({ready:true}),argentinaDay:()=>'2026-11-30',checkPersistedReport:async()=>({found:verified,stored:1,importedAt:'2026-11-30T06:07:14Z'})});
  assert.match((await api.syncFoxNow('scheduled','2026-11-30')).message,/sin confirmar/);
  assert.equal((await api.resolvePendingImport()).success,false); assert.equal(removed,false);
  verified = true;
  assert.equal((await api.resolvePendingImport()).success,true); assert.equal(removed,true);
  assert.equal(writes.lastScheduledSuccess,'2026-11-30');
});

test('agenda simulada notifica sesión vencida y mantiene pendiente sin duplicar una corrida confirmada', async () => {
  const state:any = {time:'08:00',periodMode:'current-month',auto:true}; let attempts = 0, notices = 0;
  const chrome = {storage:{local:{get:async()=>({...state}),set:async(v:any)=>Object.assign(state,v)}},alarms:{clear:async()=>{},create:async()=>{},onAlarm:{addListener:()=>{}}},notifications:{create:async()=>{notices++;}},runtime:{onInstalled:{addListener:()=>{}},onStartup:{addListener:()=>{}},onMessage:{addListener:()=>{}}}};
  const background = readFileSync('extension/fox-connector/background.js','utf8').replace('const automationValidated = false;', 'const automationValidated = true;');
  const api = runInNewContext(`${background}; ({runScheduled,dayKey})`,{chrome,Date,importScripts:()=>{},argentinaParts:()=>({hour:23,minute:59}),argentinaDay:()=>new Date().toISOString().slice(0,10),nextArgentinaTime:()=>Date.now()+86400000,syncFoxNow:async()=>{attempts++;return {success:false,message:'Sesión Fox vencida'};}});
  await api.runScheduled(); await api.runScheduled();
  assert.equal(notices,1); assert.equal(attempts,2); assert.ok(state.pendingScheduledDay);
  state.lastScheduledSuccess = api.dayKey(new Date());
  await api.runScheduled(); assert.equal(attempts,2);
});

test('al reiniciar recupera la ejecución que venció con Chrome cerrado', async () => {
  const state:any = {time:'23:59',periodMode:'current-month',auto:true,nextScheduledAt:Date.now()-60_000}; let attempts = 0;
  const chrome = {storage:{local:{get:async()=>({...state}),set:async(v:any)=>Object.assign(state,v)}},alarms:{clear:async()=>{},create:async()=>{},onAlarm:{addListener:()=>{}}},notifications:{create:async()=>{}},runtime:{onInstalled:{addListener:()=>{}},onStartup:{addListener:()=>{}},onMessage:{addListener:()=>{}}}};
  const background = readFileSync('extension/fox-connector/background.js','utf8').replace('const automationValidated = false;', 'const automationValidated = true;');
  const api = runInNewContext(`${background}; ({recover})`,{chrome,Date,importScripts:()=>{},argentinaParts:()=>({hour:23,minute:59}),argentinaDay:()=>new Date().toISOString().slice(0,10),nextArgentinaTime:()=>Date.now()+86400000,syncFoxNow:async()=>{attempts++;return {success:false,message:'Sesión vencida'};}});
  await api.recover(); assert.equal(attempts,1); assert.ok(state.pendingScheduledDay);
});
