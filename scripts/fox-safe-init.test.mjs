import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const code = ['period','background'].map(name =>
  readFileSync('extension/fox-connector/'+name+'.js','utf8')).join('\n');
const now = Date.parse('2026-12-17T11:30:00Z');
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [now])); }
  static now() { return now; }
}
const complete = {auto:true,time:'10:15',periodMode:'current-month'};
const settle = () => new Promise(resolve=>setImmediate(resolve));

function profile(input) {
  const state = structuredClone(input);
  const events = {};
  const listener = name => ({addListener(fn){ events[name]=fn; }});
  const calls = {scheduled:[],transfers:0,clears:0};
  const chrome = {
    runtime:{onInstalled:listener('install'),onStartup:listener('startup'),onMessage:listener('message')},
    storage:{local:{
      get:async keys=>Object.fromEntries(keys.map(key=>[key,state[key]])),
      set:async values=>Object.assign(state,values),
    }},
    alarms:{onAlarm:listener('alarm'),create:async(_,a)=>calls.scheduled.push(a.when),
      clear:async()=>{calls.clears++;}},
    notifications:{create:async()=>{}},
  };
  const blocked = async()=>{calls.transfers++;return {success:false};};
  runInNewContext(code,{chrome,Date:Clock,importScripts(){},syncFoxNow:blocked,resolvePendingImport:blocked});
  const fire=async (name,arg)=>{events[name](arg);await settle();};
  const message=type=>new Promise(resolve=>events.message({type:'navefox:'+type},null,resolve));
  return {state,calls,fire,message};
}

test('instalación limpia sin consentimiento ni alarma',async()=>{
  const p=profile({});
  await p.fire('install',{reason:'install'});
  assert.deepEqual(p.state,{dailyActivationV2:true});
  assert.deepEqual(p.calls,{scheduled:[],transfers:0,clears:1});
  assert.equal((await p.message('manual-availability')).allowed,false);
});

for (const auto of [false,true]) test('actualización repetida sin marca, auto='+auto,async()=>{
  const original={...complete,auto,nextScheduledAt:now-5000,automaticHistory:{first:{version:'0.2.1'}}};
  const p=profile(original);
  await p.fire('install',{reason:'update'});
  const snapshot=structuredClone(p.state);
  await p.fire('install',{reason:'update'});
  assert.deepEqual(p.state,snapshot);
  const next=Date.parse('2026-12-17T13:15:00Z');
  assert.deepEqual(p.state,{...original,dailyActivationV2:true,nextScheduledAt:auto?next:original.nextScheduledAt});
  assert.deepEqual(p.calls.scheduled,auto?[next,next]:[]);
  assert.equal(p.calls.transfers,0);
});

test('preferencias incompletas o ambiguas bloquean pendientes y envíos hasta confirmar',async()=>{
  for (const patch of [{auto:undefined},{auto:'true'},{time:undefined},{time:'25:00'},
    {periodMode:undefined},{periodMode:'unknown'},{periodMode:'custom',start:'2026-11-01',end:'2026-11-30'}]) {
    const original={...complete,...patch,pendingScheduledDay:'2026-12-16',nextScheduledAt:now-1000};
    const p=profile(original);
    await p.fire('install',{reason:'update'});
    await p.fire('startup');
    await p.fire('alarm',{name:'navefox-daily'});
    assert.equal((await p.message('sync-now')).success,false);
    assert.deepEqual(p.state,{...original,dailyActivationV2:true});
    assert.deepEqual(p.calls,{scheduled:[],transfers:0,clears:3});
    Object.assign(p.state,complete);
    await p.message('reschedule');
    assert.equal(p.calls.scheduled.length,1);
    assert.equal(p.calls.transfers,0);
  }
});
test('popup no presupone consentimiento y habilita la configuración sólo al guardar',async()=>{
  const read=name=>readFileSync('extension/fox-connector/'+name,'utf8');
  const elements=Object.fromEntries([...read('popup.html').matchAll(/id="([^"]+)"/g)]
    .map(([,id])=>[id,{hidden:true,addEventListener(event,fn){this[event]=fn;}}]));
  const p=profile({});
  let shared;
  const chrome={storage:{sync:{set:async value=>{shared=structuredClone(value);}},local:{get:async()=>({...p.state}),set:async values=>Object.assign(p.state,values)},
    onChanged:{addListener(){}}},alarms:{get:async()=>null},
    runtime:{sendMessage:msg=>p.message(msg.type.split(':')[1])}};
  runInNewContext(read('period.js')+'\n'+read('direct-import.js')+'\n'+read('popup.js'),{chrome,Date:Clock,
    document:{getElementById:id=>elements[id]}});
  await settle();
  assert.equal(elements.auto.checked,false);
  assert.equal(elements['preferences-note'].hidden,false);
  assert.equal(elements.sync.disabled,true);
  elements.time.value='10:15';
  await elements.save.click();
  assert.deepEqual(shared,{foxDailyV1:{auto:false,time:'10:15',periodMode:'current-month'}});
  assert.equal(elements['preferences-note'].hidden,true);
  assert.equal(p.state.auto,false);
  assert.equal(elements.sync.disabled,false);
  assert.equal(p.calls.transfers,0);
  assert.deepEqual(p.calls.scheduled,[]);
});
