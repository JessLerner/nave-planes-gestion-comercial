import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { bulkStaff } from '../../api/lib/bulk-staff';

// Disposable Postgres only. Run with @electric-sql/pglite available via NODE_PATH.
const requireTest = createRequire(import.meta.url);
const id = (i: number) => '00000000-0000-4000-8000-' + String(i).padStart(12,'0');
let available = false;
try { available = Boolean(requireTest.resolve('@electric-sql/pglite')); } catch { /* Optional local dependency. */ }
test('Legajos: permisos, revisión, traslados, baja indivisible e historial', {
  skip: !available && 'Requiere @electric-sql/pglite en NODE_PATH para la base temporal.',
}, async () => {
  const { PGlite } = requireTest('@electric-sql/pglite');
  const pg = new PGlite();
  try {
    const db = { query: async (sql: string, params?: unknown[]) => {
      const r = await pg.query(sql, params);
      return { rows: r.rows, rowCount: r.rows.length || r.affectedRows };
    }} as Parameters<typeof bulkStaff>[0];
    await pg.exec(`
      create type app_role as enum ('admin','gerente','supervisor','direccion');
      create type manager_assignment_source as enum ('manual','inherited');
      create table hr_roles(id uuid primary key,name text,area_id uuid,active boolean,
        app_role_mapping app_role,creates_seller_record boolean);
      create table staff_members(
        id uuid primary key default gen_random_uuid(), full_name text, dni text unique, legajo text, employment_type text,
        active boolean, role_id uuid references hr_roles, area_id uuid, responsible_staff_id uuid references staff_members,
        effective_manager_staff_id uuid references staff_members, effective_manager_source manager_assignment_source default 'inherited',
        updated_at timestamptz default now(), is_coaching boolean, is_freelance boolean,source_label text,
        deactivated_at timestamptz,deactivation_type text,deactivation_reason text);
      create table teams(id uuid primary key default gen_random_uuid(),name text,supervisor_staff_id uuid references staff_members,
        manager_staff_id uuid references staff_members, active boolean,is_sales_team boolean,created_at timestamptz default now());
      create table sellers(id uuid primary key default gen_random_uuid(),full_name text,team_id uuid references teams,
        active boolean,hire_date date,dni text unique,staff_member_id uuid references staff_members,legajo text,
        employment_type text,termination_date date);
      create table profiles(id uuid primary key, role app_role, staff_member_id uuid references staff_members, team_id uuid references teams);
      create table profile_access_permissions(profile_id uuid references profiles, capability text);
      create table staff_status_events(staff_member_id uuid references staff_members,event_type text,reason text,
        supervisor_staff_id uuid,manager_staff_id uuid,created_by uuid,occurred_at date);
      create table roster_change_log(entity_type text,entity_id uuid,action text,before_value jsonb,after_value jsonb,changed_by uuid);
      create table synthetic_sales(seller_id uuid references sellers);

      create table staff_departure_notices(staff_member_id uuid, status text);
      insert into hr_roles values
        ('${id(1)}','Gerente',null,true,'gerente',false),
        ('${id(2)}','Supervisor',null,true,'supervisor',false),
        ('${id(3)}','Vendedor',null,true,null,true);
      insert into staff_members(id,full_name,role_id,active,responsible_staff_id) values
        ('${id(10)}','G1','${id(1)}',true,null), ('${id(11)}','G2','${id(1)}',true,null),
        ('${id(12)}','S1','${id(2)}',true,'${id(10)}'), ('${id(13)}','S2','${id(2)}',true,'${id(11)}'),
        ('${id(14)}','V1','${id(3)}',true,'${id(12)}'), ('${id(15)}','V2','${id(3)}',true,'${id(12)}');
      insert into profiles values ('${id(20)}','admin',null,null), ('${id(21)}','gerente','${id(10)}',null);
      insert into staff_departure_notices values ('${id(14)}','OBSERVADO');
    `);
    for (const file of ['20261031_032_legajos_atomic_roster_sync.sql','20261031_025_preserve_manual_manager_override.sql',
      '20261130_053_preserve_profiles_during_roster_batch.sql']) {
      await pg.exec(await readFile(new URL('../../supabase/migrations/' + file, import.meta.url), 'utf8'));
    }
    await pg.exec(`update staff_members set effective_manager_source='manual',effective_manager_staff_id='${id(10)}' where id='${id(15)}';
      insert into synthetic_sales select id from sellers where staff_member_id='${id(14)}';`);
    const ids = [id(14),id(15)];
    const transfer = { ids, step:'preview', action:'transfer', destination:id(13) };
    const leave = { ids, step:'preview', action:'terminate', reason:'Motivo sintético', date:'2026-12-17' };
    const submit = (input: object, actor = id(20)) => bulkStaff(db,actor,input);
    await assert.rejects(submit(transfer,id(21)), /estructura/);
    await assert.rejects(submit(leave,id(21)), /permiso/);
    await assert.rejects(submit({...transfer,ids:[id(11)]}), /ciclo/);
    await assert.rejects(submit({...transfer,ids:[id(14),id(14)]}), /selección/);
    await assert.rejects(submit({...leave,date:'2026-02-30'}), /fecha/);
    await pg.exec(`insert into profiles values ('${id(22)}','supervisor',null,null);
      insert into profile_access_permissions values ('${id(22)}','manage_legajos')`);
    const delegated = await submit(transfer,id(22));
    assert.equal(delegated.rows?.[0].notice,false);
    await assert.rejects(submit(leave,id(22)), /permiso/);
    await pg.exec('delete from profile_access_permissions');
    await assert.rejects(submit({...transfer,step:'apply',token:delegated.token},id(22)), /permiso/);
    const preview = await submit(transfer);
    assert.equal(preview.rows?.[0].notice,true);
    const apply = {...transfer,step:'apply',token:preview.token};
    await assert.rejects(submit({...apply,ids:[id(14)]}), /cambió/);
    await pg.exec(`update profiles set role='supervisor' where id='${id(20)}'`);
    await assert.rejects(submit(apply), /permiso/);
    await pg.exec(`update profiles set role='admin' where id='${id(20)}';
      update staff_members set updated_at=now() where id='${id(13)}'`);
    await assert.rejects(submit(apply), /cambió/);
    assert.equal((await submit({...apply,token:(await submit(transfer)).token})).count,2);
    const scalar = async (sql:string) => (await pg.query(sql)).rows[0].n;
    assert.equal(await scalar('select count(*)::int n from roster_change_log'),2);
    assert.equal(await scalar(`select effective_manager_staff_id n from staff_members where id='${id(14)}'`),id(11));
    assert.equal(await scalar(`select effective_manager_staff_id n from staff_members where id='${id(15)}'`),id(10));
    assert.equal(await scalar(`select count(*)::int n from sellers s join teams t on t.id=s.team_id where t.supervisor_staff_id='${id(13)}'`),2);
    await assert.rejects(submit({...leave,ids:[id(10)]}), /cuentas/);
    const commit = {...leave,step:'apply',token:(await submit(leave)).token};
    await assert.rejects(submit(commit), /confirmar/);
    await pg.exec(`alter table staff_status_events add constraint fail_second check(staff_member_id<>'${id(15)}')`);
    await assert.rejects(submit({...commit,confirmTermination:true}), /fail_second/);
    assert.equal(await scalar('select count(*)::int n from staff_status_events'),0);
    assert.equal(await scalar('select count(*)::int n from staff_members where active'),6);
    await pg.exec('alter table staff_status_events drop constraint fail_second');
    assert.equal((await submit({...commit,confirmTermination:true})).count,2);
    assert.equal(await scalar("select count(*)::int n from staff_status_events where occurred_at='2026-12-17' and event_type='termination'"),2);
    assert.equal(await scalar('select count(*)::int n from synthetic_sales x join sellers s on s.id=x.seller_id where not s.active'),1);
    assert.equal(await scalar('select status n from staff_departure_notices'),'OBSERVADO');
    await assert.rejects(submit({...commit,confirmTermination:true}), /cambió/);
  } finally { await pg.close(); }
});
