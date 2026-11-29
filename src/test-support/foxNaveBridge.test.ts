import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

test('puente responde sólo al identificador de la importación solicitada', async () => {
  const listeners = new Set<(event: any) => void>();
  const origin = 'https://gestioncomercial.naveplan.workers.dev';
  let handler: any;
  const win = {
    addEventListener: (_: string, fn: (event: any) => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: (event: any) => void) => listeners.delete(fn),
    postMessage: (data: any) => {
      for (const fn of listeners) fn({source:win,origin,data:{type:'navefox:import-result',id:'wrong',success:true,runId:'wrong'}});
      queueMicrotask(() => { for (const fn of listeners) fn({source:win,origin,data:{type:'navefox:import-result',id:data.id,success:true,runId:'correct',stored:1}}); });
    },
  };
  runInNewContext(readFileSync('extension/fox-connector/nave-bridge.js','utf8'), {chrome:{runtime:{onMessage:{addListener:(fn: unknown) => {handler=fn;}}}}, window:win, location:{origin}, crypto:{randomUUID:()=>'11111111-1111-4111-8111-111111111111'}, setTimeout, clearTimeout});
  const result = await new Promise<any>(resolve => handler({type:'navefox:deliver-report',base64:'c3ludGhldGlj'}, {}, resolve));
  assert.equal(result.runId,'correct');
  assert.equal(result.stored,1);
  assert.equal(listeners.size,0);
});
