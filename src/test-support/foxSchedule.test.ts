import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

test('programación diaria permanece desactivada hasta habilitarla', async () => {
  let enabled = false, clears = 0, creates = 0;
  const chrome = {
    storage:{local:{get:async()=>({time:'08:00',auto:enabled})}},
    alarms:{clear:async()=>{clears++;},create:async()=>{creates++;},onAlarm:{addListener:()=>{}}},
    runtime:{onInstalled:{addListener:()=>{}},onStartup:{addListener:()=>{}},onMessage:{addListener:()=>{}}},
  };
  const schedule = runInNewContext(`${readFileSync('extension/fox-connector/background.js','utf8')}; schedule`,{chrome,Date,importScripts:()=>{}}) as () => Promise<void>;
  await schedule(); assert.equal(clears,1); assert.equal(creates,0);
  enabled = true;
  await schedule(); assert.equal(creates,1);
});
