import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { prepare, readExport, source } from '../supabase/functions/sync-app-control-sales/export.ts';

const container = process.argv[2];
assert.equal(container,'supabase_db_naveplan_local_bootstrap');
const database = 'rev10_test_' + randomUUID().replaceAll('-','');
const psql = ['exec','-i',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d',database];
const sql = (query) => execFileSync('docker',psql,{input:query,encoding:'utf8'}).trim();
const migration = name => readFileSync('supabase/migrations/'+name,'utf8');
const schema = migration('20261024_001_nave_planes_schema.sql');
function table(sql,name) {
  const match = sql.match(new RegExp('create table (?:if not exists )?public\\.'+name+' \\(.*?\\n\\);','s'));
  assert.ok(match,name); return match[0];
}
const base = {Fecha:'2026-11-24',Cliente:'Cliente sintético privado',Marca:'Marca',Vendedor:'Vendedor prueba','Equipo de Venta':'Equipo prueba','N° Suscripción':null};
const id = randomUUID();
const row = {...base,'ID Venta':id};
let payload, status=200;
const requests = [];
const server = createServer(async(req,res)=>{
  let body=''; for await (const chunk of req) body+=chunk;
  requests.push({method:req.method,body:JSON.parse(body)});
  res.writeHead(status,{'content-type':'application/json'});
  res.end(JSON.stringify(payload));
});
server.listen(0,'127.0.0.1'); await once(server,'listening');
const token='private-fixture-token';
const endpoint='https://script.google.com/macros/s/synthetic/exec';
const send = (_url,opts)=>fetch('http://127.0.0.1:'+server.address().port,opts);
const read = ()=>readExport(endpoint,token,send);
async function batch(rows,legacy=[]) {
  payload={status:'success',data:{idVentas:rows,filasSinId:legacy}};
  const got=await read(); return prepare(got.rows,got.legacy);
}
function run() {
  return sql("insert into public.source_sync_runs(source_key,row_count,run_status) values('"+source+"',0,'running') returning id;");
}
function query(run,rows,failure=null) {
  return "select public.finish_app_control_sales('"+run+"',$test$"+JSON.stringify(rows)+"$test$::jsonb,"+(failure?"'"+failure+"'":"null")+");";
}
const finish = (rows) => Number(sql(query(run(),rows)));
const existing = ()=>sql("select id||':'||coalesce(subscription_number,'')||':'||operation_date from public.sales_operations where external_id='"+source+":"+id+"'");
function parallel(query) {
  const proc=spawn('docker',psql,{stdio:['pipe','pipe','inherit']});
  let out='';proc.stdout.on('data',data=>out+=data);
  const done=once(proc,'close');proc.stdin.end(query);
  return done.then(([code])=>{assert.equal(code,0);return out.trim()});
}
execFileSync('docker',['exec',container,'createdb','-U','postgres','-T','template0',database]);
try {
  // Real owning DDL with isolated fixtures for unrelated foreign keys.
  sql("create schema auth; create table auth.users(id uuid primary key);"+
    schema.slice(schema.indexOf('create type public.app_role'),schema.indexOf('create table public.profiles'))+
    ['profiles','teams','sellers','sales_operations'].map(n=>table(schema,n)).join('\n')+
    table(migration('20261024_003_scoring_landing_zone.sql'),'source_sync_runs')+
    'alter table public.teams add column active boolean default true, add column is_sales_team boolean default true;alter table public.sales_operations add column used_car_details jsonb;');
  sql(migration('20261114_045_app_control_sales_ingestion.sql'));
  sql(migration('20261130170000_atomic_app_control_sales.sql'));
  sql("insert into public.teams(name,branch) values('Equipo prueba','Prueba');insert into public.sellers(full_name,team_id,hire_date) select 'Vendedor prueba',id,current_date from public.teams;");
  const first=await batch([row]);
  assert.equal(finish(first),0);const original=existing();
  assert.equal(finish(first),0);assert.equal(existing(),original);
  const assigned=await batch([{...row,'N° Suscripción':'SX-1'}]);
  assert.equal(finish(assigned),0);assert.equal(existing(),original.replace('::',':SX-1:'));
  assert.equal(finish(first),0);assert.ok(existing().includes(':SX-1:'));
  sql("insert into public.sales_operations(operation_date,client_name,brand,subscription_number) values(current_date,'manual','Marca','MANUAL')");
  assert.equal(finish(await batch([{...row,'ID Venta':randomUUID(),'N° Suscripción':'manual'}])),1);
  assert.equal(sql("select count(*) from public.sales_operations where external_id is null and subscription_number='MANUAL'"),'1');
  assert.equal(finish(await batch([{...row,'ID Venta':randomUUID(),'N° Suscripción':'SX-1'}])),1);
  assert.equal(finish(await batch([row,row])),2);
  const ok={...row,'ID Venta':randomUUID()};
  assert.equal(finish(await batch([ok,{...row,'ID Venta':null},{...row,'ID Venta':randomUUID(),Vendedor:'ausente'}],[39])),2);
  assert.equal(sql('select count(*) from public.source_sync_errors where source_sheet_row=39'),'1');
  const same=await batch([{...row,'ID Venta':randomUUID()}]);
  assert.deepEqual(await Promise.all([parallel(query(run(),same)),parallel(query(run(),same))]),['0','0']);
  const contested=[]; for (let i=0;i<2;i++) contested.push(await batch([{...row,'ID Venta':randomUUID(),'N° Suscripción':'RACE'}]));
  assert.deepEqual((await Promise.all(contested.map(entries=>parallel(query(run(),entries))))).sort(),['0','1']);
  assert.equal(sql('select count(*) from public.sales_operations'),'5');
  // Upgrade a populated snapshot. Keep the earlier checks for the old single-SX schema.
  sql(migration('20261212220000_sales_subscription_client.sql'));
  const shared = await batch([
    {...row,'N° Suscripción':'SX-1'},
    {...row,'ID Venta':randomUUID(),Cliente:'Otro cliente de prueba','N° Suscripción':'sx-1'},
  ]);
  assert.equal(finish(shared),0);
  assert.equal(finish([...shared].reverse()),0);
  assert.equal(existing(),original.replace('::',':SX-1:'));
  assert.equal(sql("select count(distinct id) from public.sales_operations where lower(subscription_number)='sx-1'"),'2');
  assert.equal(finish(await batch([{...row,'ID Venta':randomUUID(),Cliente:'  OTRO   cliente de prueba','N° Suscripción':' SX-1 '}])),1);
  assert.equal(sql('select count(*) from public.sales_operations'),'6');
  payload={status:'error',message:'Error: Acceso denegado.'};
  await assert.rejects(read,/producer_auth/);
  sql(query(run(),[],'producer_auth'));
  payload={status:'success',data:{idVentas:[row]}};
  await assert.rejects(read,/invalid_contract/);
  sql(query(run(),[],'invalid_contract'));
  assert.equal(sql("select count(*) from public.source_sync_runs where run_status='failed'"),'2');
  assert.ok(requests.every(r=>r.method==='POST' && r.body.token===token && r.body.action==='exportIdVentas'));
  const audit=sql('select to_jsonb(r) from public.source_sync_runs r;select to_jsonb(e) from public.source_sync_errors e;select to_jsonb(a) from public.app_control_sale_receipts a;');
  for(const sensitive of [base.Cliente,base.Vendedor,endpoint,token,'MANUAL']) assert.ok(!audit.includes(sensitive));
  assert.equal(sql('select count(*) from public.source_sync_errors where source_row is not null'),'0');
  console.log('OK: HTTP privado, contrato y autenticación, PostgreSQL, reintentos, SX posterior, colisiones, históricos, fallo parcial, concurrencia y auditoría.');
} finally {
  server.close();
  execFileSync('docker',['exec',container,'dropdb','-U','postgres',database]);
}
