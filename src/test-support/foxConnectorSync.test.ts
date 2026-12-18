import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
test('sincronización evita ejecuciones simultáneas y exige confirmación del corte', async () => {
  let update: ((id:number,change:{status:string})=>void) | undefined;
  let resume!: () => void;
  const gate = new Promise<void>(resolve => {resume=resolve;});
  const stored: any[] = [];
  const chrome = {
    storage:{local:{get:async()=>({start:'2026-11-01',end:'2026-11-30'}),set:async(value:unknown)=>{stored.push(value);},remove:async()=>{}}},
    tabs:{query:async()=>[{id:1,url:'https://foxcrm.net/app/reporte_cartera_leads.php'},{id:2,url:'https://gestioncomercial.naveplan.workers.dev/'}],
      onUpdated:{addListener:(fn:typeof update)=>{update=fn;},removeListener:()=>{update=undefined;}},
      reload:async()=>{queueMicrotask(()=>update?.(1,{status:'complete'}));},
      sendMessage:async (_id:number,message:{type:string}) => {
        if(message.type==='inspect-fox-report'||message.type==='navefox:probe') return {ready:true};
        if(message.type==='capture-current-report') {await gate;return {report:{base64:'c3ludGhldGlj'},extractedAt:'2026-11-29T20:56:00Z'};}
        return {success:true,runId:'synthetic-run',stored:1};
      }},
  };
  const sync = runInNewContext(`${readFileSync('extension/fox-connector/sync-core.js','utf8')}; syncFoxNow`, {chrome,URL,Date,setTimeout,clearTimeout,foxPeriod:(s:any)=>({start:s.start,end:s.end}),hasNaveConnection:()=>true,checkNaveSession:async()=>({ready:true}),sendNaveReport:async()=>({success:true,runId:'synthetic-run',stored:1})}) as () => Promise<any>;
  const first = sync();
  assert.equal((await sync()).success,false);
  resume();
  assert.equal((await first).success,true);
  assert.equal(stored[1].lastSuccess.stored,1);
  assert.equal(update,undefined);
});
test('un resultado incierto bloquea otro envío hasta revisión', async () => {
  let pending: unknown, deliveries = 0;
  let update: ((id:number,change:{status:string})=>void) | undefined;
  const chrome = {
    storage:{local:{get:async()=>({start:'2026-11-01',end:'2026-11-30',pendingImport:pending}),set:async(value:any)=>{if(value.pendingImport) pending=value.pendingImport;},remove:async()=>{pending=undefined;}}},
    tabs:{query:async()=>[{id:1,url:'https://foxcrm.net/app/reporte_cartera_leads.php'},{id:2,url:'https://gestioncomercial.naveplan.workers.dev/'}],
      onUpdated:{addListener:(fn:typeof update)=>{update=fn;},removeListener:()=>{update=undefined;}},reload:async()=>{queueMicrotask(()=>update?.(1,{status:'complete'}));},
      sendMessage:async (_id:number,message:{type:string}) => {
        if(message.type==='inspect-fox-report'||message.type==='navefox:probe') return {ready:true};
        if(message.type==='capture-current-report') return {report:{base64:'c3ludGhldGlj'},extractedAt:'2026-11-29T20:56:00Z'};
        deliveries++; throw new Error('conexión perdida');
      }},
  };
  const sync = runInNewContext(`${readFileSync('extension/fox-connector/sync-core.js','utf8')}; syncFoxNow`, {chrome,URL,Date,setTimeout,clearTimeout,foxPeriod:(s:any)=>({start:s.start,end:s.end}),hasNaveConnection:()=>true,checkNaveSession:async()=>({ready:true}),sendNaveReport:async()=>{deliveries++;throw new Error('conexión perdida');}}) as () => Promise<any>;
  assert.equal((await sync()).success,false);
  assert.ok(pending);
  assert.match((await sync()).message,/sin confirmar/);
  assert.equal(deliveries,1);
});
test('sesión de Administración vencida impide capturar o enviar', async () => {
  let deliveries = 0;
  const chrome = {
    storage:{local:{get:async()=>({start:'2026-11-01',end:'2026-11-30'}),set:async()=>{throw new Error('no debe guardar');}}},
    tabs:{query:async()=>[{id:1,url:'https://foxcrm.net/app/reporte_cartera_leads.php'},{id:2,url:'https://gestioncomercial.naveplan.workers.dev/'}],
      sendMessage:async (_id:number,message:{type:string}) => {
        if(message.type==='inspect-fox-report') return {ready:true};
        if(message.type==='navefox:probe') return {ready:false};
        deliveries++; throw new Error('no debe enviar');
      }},
  };
  const sync = runInNewContext(`${readFileSync('extension/fox-connector/sync-core.js','utf8')}; syncFoxNow`, {chrome,URL,Date,setTimeout,clearTimeout,foxPeriod:(s:any)=>({start:s.start,end:s.end}),hasNaveConnection:()=>false,sendNaveReport:async()=>{deliveries++;}}) as () => Promise<any>;
  assert.equal((await sync()).success,false);
  assert.equal(deliveries,0);
});
test('sesión Fox vencida no envía al importador', async () => {
  let captures = 0, deliveries = 0;
  const chrome = {
    storage:{local:{get:async()=>({start:'2026-11-01',end:'2026-11-30'})}},
    tabs:{query:async()=>[{id:1,url:'https://foxcrm.net/app/reporte_cartera_leads.php'},{id:2,url:'https://gestioncomercial.naveplan.workers.dev/'}],
      sendMessage:async (_id:number,message:{type:string}) => {
        if(message.type==='inspect-fox-report') return {ready:false};
        if(message.type==='navefox:probe') return {ready:true};
        if(message.type==='capture-current-report') captures++; else deliveries++;
        throw new Error('no debe enviar');
      }},
  };
  const sync = runInNewContext(`${readFileSync('extension/fox-connector/sync-core.js','utf8')}; syncFoxNow`, {chrome,URL,Date,setTimeout,clearTimeout,foxPeriod:(s:any)=>({start:s.start,end:s.end}),hasNaveConnection:()=>true,checkNaveSession:async()=>({ready:true}),sendNaveReport:async()=>{deliveries++;}}) as () => Promise<any>;
  assert.equal((await sync()).success,false);
  assert.equal(captures,0); assert.equal(deliveries,0);
});
