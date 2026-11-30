import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

test('programación diaria permanece desactivada aunque exista una preferencia previa', async () => {
  let enabled = false, clears = 0, creates = 0;
  let messageHandler: ((message:{type:string},sender:unknown,respond:(value:any)=>void)=>unknown) | undefined;
  const chrome = {
    storage:{local:{get:async()=>({time:'08:00',auto:enabled})}},
    alarms:{clear:async()=>{clears++;},create:async()=>{creates++;},onAlarm:{addListener:()=>{}}},
    runtime:{onInstalled:{addListener:()=>{}},onStartup:{addListener:()=>{}},onMessage:{addListener:(fn:typeof messageHandler)=>{messageHandler=fn;}}},
  };
  const schedule = runInNewContext(`${readFileSync('extension/fox-connector/background.js','utf8')}; schedule`,{chrome,Date,importScripts:()=>{}}) as () => Promise<void>;
  await schedule(); assert.equal(clears,1); assert.equal(creates,0);
  enabled = true;
  await schedule(); assert.equal(clears,2); assert.equal(creates,0);
  let result:any;
  messageHandler?.({type:'navefox:sync-now'}, {}, value => {result=value;});
  assert.equal(result.success,false);
});
