import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

test('canal externo restringe origen y marco, y correlaciona la respuesta de la corrida', async () => {
  let connect!: (port:any)=>void;
  const context = {chrome:{runtime:{onConnectExternal:{addListener:(fn:any)=>{connect=fn;}}}},URL,crypto:{randomUUID:()=> '11111111-1111-4111-8111-111111111111'},setTimeout,clearTimeout};
  const api = runInNewContext(`${readFileSync('extension/fox-connector/secure-channel.js','utf8')}; ({hasNaveConnection,sendNaveReport})`,context);
  let closed = false;
  connect({name:'navefox-v1',sender:{url:'https://evil.example/',frameId:0,tab:{id:1}},disconnect:()=>{closed=true;}});
  assert.equal(closed,true); assert.equal(api.hasNaveConnection(),false);
  let receive!: (message:any)=>void;
  const port = {name:'navefox-v1',sender:{url:'https://gestioncomercial.naveplan.workers.dev/',frameId:0,tab:{id:2}},onMessage:{addListener:(fn:any)=>{receive=fn;}},onDisconnect:{addListener:()=>{}},postMessage:(message:any)=>{
    receive({type:'navefox:import-result',id:'otro',success:true,runId:'incorrecto'});
    receive({type:'navefox:import-result',id:message.id,success:true,runId:'corrida-confirmada',stored:1});
  }};
  connect(port); assert.equal(api.hasNaveConnection(),true);
  const result = await api.sendNaveReport({base64:'c3ludGhldGlj'});
  assert.equal(result.runId,'corrida-confirmada');
});
