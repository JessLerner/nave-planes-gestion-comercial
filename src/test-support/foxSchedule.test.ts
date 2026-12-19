import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

test('la Orden 002 impide programar incluso con una preferencia activada', async () => {
  let enabled = false, clears = 0, creates = 0;
  let messageHandler: ((message:{type:string},sender:unknown,respond:(value:any)=>void)=>unknown) | undefined;
  const chrome = {
    storage:{local:{get:async()=>({time:'08:00',auto:enabled}),set:async()=>{}}},
    alarms:{clear:async()=>{clears++;},create:async()=>{creates++;},onAlarm:{addListener:()=>{}}},
    runtime:{onInstalled:{addListener:()=>{}},onStartup:{addListener:()=>{}},onMessage:{addListener:(fn:typeof messageHandler)=>{messageHandler=fn;}}},
  };
  const schedule = runInNewContext(`${readFileSync('extension/fox-connector/background.js','utf8')}; schedule`,{chrome,Date,importScripts:()=>{},nextArgentinaTime:()=>Date.now()+10000}) as () => Promise<void>;
  await schedule(); assert.equal(clears,1); assert.equal(creates,0);
  enabled = true;
  await schedule(); assert.equal(clears,2); assert.equal(creates,0);
  assert.ok(messageHandler);
});

test('la instalación sin preferencias deja la agenda en pausa', async () => {
  const state:any = {}; let attempts=0, when=0;
  const chrome={storage:{local:{get:async()=>({...state}),set:async(v:any)=>Object.assign(state,v)}},alarms:{clear:async()=>{},create:async(_name:string,v:any)=>{when=v.when;},onAlarm:{addListener:()=>{}}},runtime:{onInstalled:{addListener:()=>{}},onStartup:{addListener:()=>{}},onMessage:{addListener:()=>{}}}};
  const next = Date.now()+3600000;
  const api=runInNewContext(`${readFileSync('extension/fox-connector/background.js','utf8')}; ({initializeSchedule})`,{chrome,Date,importScripts:()=>{},argentinaDay:()=> '2026-11-30',nextArgentinaTime:(_now:Date,time:string)=>{assert.equal(time,'08:00');return next;},syncFoxNow:async()=>{attempts++;}});
  await api.initializeSchedule();
  assert.equal(state.auto,undefined); assert.equal(state.periodMode,undefined); assert.equal(state.time,undefined);
  assert.equal(when,0); assert.equal(attempts,0);
});
