import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Duplex, PassThrough } from 'node:stream';
import test from 'node:test';
import { Pool } from 'pg';

const container = 'nave-fox-hist-test-20261210';
const enabled = process.env.FOX_HISTORY_ISOLATED_CONTAINER === container;
const id = (suffix:string) => `00000000-0000-4000-8000-${suffix.padStart(12,'0')}`;
const admin=id('1'), managerA=id('2'), supervisorA=id('3'), managerB=id('4'), sellerA=id('5'), sellerB=id('6'), team=id('7');

function socketLike(stream:Duplex) {
  const socket = stream as Duplex & {setNoDelay:()=>unknown;connect:()=>unknown;ref:()=>unknown;unref:()=>unknown};
  socket.setNoDelay=()=>socket;
  socket.ref=()=>socket;
  socket.unref=()=>socket;
  socket.connect=()=>{queueMicrotask(()=>socket.emit('connect'));return socket;};
  return socket;
}

test('el adaptador pg implementa ref y unref sin modificar el cliente', () => {
  const socket=socketLike(new PassThrough());
  assert.equal(socket.ref(),socket); assert.equal(socket.unref(),socket); assert.equal(socket.setNoDelay(),socket);
  socket.destroy();
});

function isolatedPool(database:string) {
  return new Pool({user:'postgres',password:'fox_synthetic_only',database,ssl:false,connectionTimeoutMillis:10000,max:6,stream:() => {
    const child = spawn('docker',['exec','-i',container,'nc','127.0.0.1','5432'],{stdio:['pipe','pipe','pipe']});
    return socketLike(Duplex.from({readable:child.stdout,writable:child.stdin}));
  }} as never);
}

test('Fox: historial oficial transaccional, jerarquía congelada y compatibilidad de períodos', {skip:!enabled,timeout:120000}, async context => {
  const isolation = execFileSync('docker',['inspect',container,'--format','{{.HostConfig.NetworkMode}} {{json .NetworkSettings.Ports}} {{json .Mounts}}'],{encoding:'utf8'}).trim();
  assert.equal(isolation,'none {} []','la prueba exige contenedor sin red, puertos ni volúmenes');
  const database = `fox_synthetic_${randomBytes(5).toString('hex')}`;
  const adminPool = isolatedPool('postgres');
  await adminPool.query(`create database ${database}`);
  await adminPool.end();
  const db = isolatedPool(database);
  const saved = {POSTGRES_URL:process.env.POSTGRES_URL,DATABASE_URL:process.env.DATABASE_URL,SUPABASE_URL:process.env.SUPABASE_URL,SUPABASE_ANON_KEY:process.env.SUPABASE_ANON_KEY};
  try {
    await db.query(`
      create table public.profiles(id uuid primary key,role text,staff_member_id uuid,team_id uuid);
      create table public.staff_members(id uuid primary key,full_name text);
      create table public.teams(id uuid primary key,name text,supervisor_staff_id uuid,manager_staff_id uuid);
      create table public.sellers(id uuid primary key,full_name text,team_id uuid,staff_member_id uuid,active boolean);
      create table public.fox_user_mappings(fox_user_key text primary key,seller_id uuid);
      create table public.fox_import_runs(id uuid primary key default gen_random_uuid(),snapshot_date date,period_start date,period_end date,source_file_name text,source_file_sha256 text,received_rows int,imported_by uuid,created_at timestamptz default now(),status text default 'completed',stored_rows int default 0,unmapped_rows int default 0,summary jsonb default '{}'::jsonb);
      create table public.fox_lead_daily_snapshots(snapshot_date date,fox_lead_id text,entry_date date,managed_at timestamptz,closed_at timestamptz,fox_user_name text,fox_user_key text,fox_supervisor_name text,fox_supervisor_key text,seller_id uuid,team_id uuid,lead_status text,lead_source text,channel text,branch text,brand text,close_reason text,sold boolean,import_run_id uuid,imported_at timestamptz default now(),primary key(snapshot_date,fox_lead_id));
      create table public.fox_leads(fox_lead_id text primary key,first_seen_date date,last_snapshot_date date,entry_date date,managed_at timestamptz,closed_at timestamptz,fox_user_name text,fox_user_key text,fox_supervisor_name text,fox_supervisor_key text,seller_id uuid,team_id uuid,lead_status text,lead_source text,channel text,branch text,brand text,close_reason text,sold boolean,last_import_run_id uuid,updated_at timestamptz default now());
    `);
    await db.query(readFileSync('supabase/migrations/20261210171500_fox_monthly_aggregates.sql','utf8'));
    await db.query(`insert into public.profiles(id,role,staff_member_id,team_id) values($1,'admin',null,null),($2,'gerente',$2,null),($3,'supervisor',$3,$5),($4,'gerente',$4,null)`,[admin,managerA,supervisorA,managerB,team]);
    await db.query(`insert into public.staff_members(id,full_name) values($1,'Synthetic manager A'),($2,'Synthetic supervisor A'),($3,'Synthetic manager B')`,[managerA,supervisorA,managerB]);
    await db.query(`insert into public.teams(id,name,supervisor_staff_id,manager_staff_id) values($1,'Synthetic team',$2,$3)`,[team,supervisorA,managerA]);
    await db.query(`insert into public.sellers(id,full_name,team_id,active) values($1,'Synthetic seller A',$3,true),($2,'Synthetic seller B',$3,true)`,[sellerA,sellerB,team]);
    await db.query(`insert into public.fox_user_mappings values('synthetic a',$1),('synthetic b',$2)`,[sellerA,sellerB]);
    const grants = await db.query(`select has_table_privilege('anon','public.fox_monthly_scopes','select') as anon,has_table_privilege('authenticated','public.fox_monthly_scopes','select') as authenticated`);
    assert.equal(grants.rows[0].anon,false); assert.equal(grants.rows[0].authenticated,false);

    process.env.POSTGRES_URL='postgres://synthetic:synthetic@127.0.0.1:54322/synthetic';
    process.env.DATABASE_URL=process.env.POSTGRES_URL; process.env.SUPABASE_URL='https://synthetic.invalid'; process.env.SUPABASE_ANON_KEY='synthetic';
    context.mock.method(globalThis,'fetch',async (_url: string | URL | Request, options?: RequestInit) => {
      const token = new Headers(options?.headers).get('authorization')?.replace('Bearer ','');
      return Response.json({id:token});
    });
    const realConnect = Pool.prototype.connect;
    context.mock.method(Pool.prototype,'connect',function(this:Pool,callback?:unknown) {
      return (realConnect as Function).call(db,callback);
    } as never);
    const {default:importHandler} = await import('../../api/fox-leads-import');
    const {default:historyHandler} = await import('../../api/fox-monthly-history');
    const invoke = async (handler:any,request:any) => {
      let code=0,payload:any; const res={status(n:number){code=n;return res;},json(value:unknown){payload=value;return res;}};
      await handler(request,res); return {code,payload};
    };
    const report = (periodStart:string,periodEnd:string,extractedAt:string,hash:string,leads:any[],reportMode?:string) => ({method:'POST',headers:{authorization:`Bearer ${admin}`},body:{snapshotDate:periodEnd,periodStart,periodEnd,extractedAt,fileName:'synthetic.xls',fileHash:hash.repeat(64),leads,reportMode}});
    const lead = (leadId:string,name:string,status='Sin gestión') => ({leadId,foxUserName:name,status});
    const first = report('2026-11-01','2026-11-30','2026-11-20T12:00:00Z','a',[lead('A','Synthetic A'),lead('B','Synthetic B','Cerrado')],'official_month');
    const one=await invoke(importHandler,first); assert.equal(one.code,200);
    const repeat=await invoke(importHandler,first); assert.equal(repeat.payload.repeated,true); assert.equal(repeat.payload.runId,one.payload.runId);
    const two=await invoke(importHandler,report('2026-11-01','2026-11-30','2026-11-21T12:00:00Z','b',[lead('A','Synthetic A')],'official_month')); assert.equal(two.code,200);
    let rows=await db.query(`select sum(total_leads)::int n from public.fox_monthly_scopes where month_start='2026-11-01'`); assert.equal(rows.rows[0].n,1);
    await db.query(`update public.teams set manager_staff_id=$1 where id=$2`,[managerB,team]);
    const dec=await invoke(importHandler,report('2026-12-01','2026-12-31','2026-12-01T12:00:00Z','c',[lead('B','Synthetic B')],'official_month')); assert.equal(dec.code,200);
    const custom=await invoke(importHandler,report('2026-12-01','2026-12-15','2026-12-02T12:00:00Z','d',[lead('A','Synthetic A')],'custom')); assert.equal(custom.code,200);
    rows=await db.query(`select count(*)::int n from public.fox_monthly_runs`); assert.equal(rows.rows[0].n,2);
    const legacy=await invoke(importHandler,report('2026-12-01','2026-12-16','2026-12-03T12:00:00Z','e',[lead('A','Synthetic A')])); assert.equal(legacy.code,200);
    rows=await db.query(`select count(*)::int n from public.fox_monthly_runs`); assert.equal(rows.rows[0].n,2);
    const history = (token:string) => invoke(historyHandler,{method:'GET',headers:{authorization:`Bearer ${token}`},query:{}});
    const managerHistory=await history(managerA); assert.equal(managerHistory.code,200); assert.equal(managerHistory.payload.months[0].total_leads,1);
    assert.equal(managerHistory.payload.bySeller[0].seller_id,sellerA);
    const otherHistory=await history(managerB); assert.equal(otherHistory.code,200); assert.equal(otherHistory.payload.ready,false);
    const supervisorHistory=await history(supervisorA); assert.equal(supervisorHistory.payload.months[0].total_leads,1);
    const adminHistory=await history(admin); assert.equal(adminHistory.payload.months[0].total_leads,1);
    assert.doesNotMatch(JSON.stringify(adminHistory.payload),/fox_lead_id|fox_user_name|Synthetic A/);
    await db.query(`create function public.synthetic_fail() returns trigger language plpgsql as $$begin raise exception 'synthetic failure'; end$$; create trigger synthetic_failure before insert on public.fox_monthly_scopes for each row execute function public.synthetic_fail()`);
    const fail=await invoke(importHandler,report('2026-12-01','2026-12-31','2026-12-04T12:00:00Z','f',[lead('C','Synthetic A')],'official_month')); assert.equal(fail.code,500);
    rows=await db.query(`select sum(total_leads)::int n from public.fox_monthly_scopes where month_start='2026-12-01'`); assert.equal(rows.rows[0].n,1);
    rows=await db.query(`select count(*)::int n from public.fox_lead_daily_snapshots where snapshot_date='2026-12-31' and fox_lead_id='B'`); assert.equal(rows.rows[0].n,1);
    await db.query(`drop trigger synthetic_failure on public.fox_monthly_scopes`);
    const lock = await db.connect();
    await lock.query('begin');
    await lock.query("select pg_advisory_xact_lock(hashtext('nave:fox:full-report'))");
    const concurrentReport=report('2026-12-01','2026-12-31','2026-12-05T12:00:00Z','9',[lead('D','Synthetic A')],'official_month');
    const pendingA=invoke(importHandler,concurrentReport), pendingB=invoke(importHandler,concurrentReport);
    await new Promise(resolve=>setTimeout(resolve,150));
    await lock.query('commit'); lock.release();
    const [runA,runB]=await Promise.all([pendingA,pendingB]);
    assert.equal(runA.code,200); assert.equal(runB.code,200); assert.equal(runA.payload.runId,runB.payload.runId);
    assert.equal([runA.payload.repeated,runB.payload.repeated].filter(Boolean).length,1);
    rows=await db.query(`select sum(total_leads)::int n from public.fox_monthly_scopes where month_start='2026-12-01'`); assert.equal(rows.rows[0].n,1);
  } finally {
    for (const [key,value] of Object.entries(saved)) {if(value === undefined) delete process.env[key];else process.env[key]=value;}
    await db.end();
  }
});
