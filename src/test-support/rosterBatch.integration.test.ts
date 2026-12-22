import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Client } from 'pg';
import { reviewRosterBatch } from '../../api/lib/roster-batch';
import type { BatchRow } from '../../api/lib/roster-batch-plan';

const url = process.env.NAVE_ROSTER_BATCH_TEST_URL;
const uid = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const row = (line: number, name: string, category: string, supervisor = '', manager = ''): BatchRow => ({
  line, name, category, supervisor, manager, dni: String(19000000 + line), legajo: String(line),
  nomina: 'PDA', status: 'ACTIVO', coaching: false,
});

test('lote de nómina: lectura, vigencia, rollback, cuentas y UUID de ventas', { skip: !url }, async t => {
  const target = new URL(url!);
  assert.equal(target.hostname, '127.0.0.1');
  assert.equal(target.pathname, '/nave_roster_batch_test');
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    // Disposable schema for the actual Legajos projection and bulk SQL.
    await db.query(`
      create schema naveplan_private;
      create type app_role as enum ('admin','gerente','supervisor','direccion');
      create type manager_assignment_source as enum ('manual','inherited');
      create table hr_roles(id uuid primary key,name text,area_id uuid,active boolean,
        app_role_mapping app_role,creates_seller_record boolean);
      create table hr_role_source_labels(role_id uuid references hr_roles,source_label text);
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
      create table naveplan_private.platform_owner(profile_id uuid references profiles);
      create table profile_access_permissions(profile_id uuid references profiles, capability text);
      create table staff_departure_notices(staff_member_id uuid,status text);
      create table staff_status_events(staff_member_id uuid references staff_members,event_type text,reason text,
        supervisor_staff_id uuid,manager_staff_id uuid,created_by uuid,occurred_at timestamptz);
      create table hr_import_runs(source_name text,status text,received_rows int,summary jsonb,created_by uuid);
      create table roster_change_log(entity_type text,entity_id uuid,action text,before_value jsonb,after_value jsonb,changed_by uuid);
      create table synthetic_sales(seller_id uuid references sellers);
    `);
    const roleSetup = [
      [1, 'Dirección', 'direccion', false], [2, 'Supervisor', 'supervisor', false], [3, 'Vendedor', null, true],
    ] as const;
    for (const [id, name, mapping, seller] of roleSetup) {
      await db.query('insert into hr_roles values($1,$2,$3,true,$4,$5)', [uid(id), name, uid(10), mapping, seller]);
    }
    await db.query(`insert into staff_members(id,full_name,dni,legajo,employment_type,active,role_id,area_id,is_coaching,is_freelance)
      values($1,'VENDEDOR HISTÓRICO','19000004','4','PDA',true,$4,$5,false,false),
      ($2,'GERENCIA ANTERIOR','19000008','8','PDA',true,'00000000-0000-4000-8000-000000000001',$5,false,false),
      ($3,'CUENTA PROTEGIDA','19000009','9','PDA',true,$6,$5,false,false)`,
      [uid(20), uid(21), uid(22), uid(3), uid(10), uid(2)]);
    const migration = (file: string) => readFile(new URL('../../supabase/migrations/' + file, import.meta.url), 'utf8');
    await db.query(await migration('20261031_032_legajos_atomic_roster_sync.sql'));
    await db.query(await migration('20261031_025_preserve_manual_manager_override.sql'));
    await db.query(await migration('20261130_053_preserve_profiles_during_roster_batch.sql'));
    await db.query("update staff_members set effective_manager_staff_id=$2,effective_manager_source='inherited' where id=$1", [uid(20), uid(21)]);
    await db.query('insert into synthetic_sales select id from sellers where staff_member_id=$1', [uid(20)]);
    const sale = (await db.query('select seller_id from synthetic_sales')).rows[0].seller_id;
    await db.query('update staff_members set active=false where id=$1', [uid(20)]);
    await db.query("insert into profiles(id,role,staff_member_id) values($1,'admin',$2),($3,'admin',null)", [uid(100), uid(22), uid(101)]);
    await db.query('insert into naveplan_private.platform_owner values($1)', [uid(100)]);

    const rows = [
      row(4, 'VENDEDOR HISTÓRICO', 'Vendedor', 'NUEVO SUPERVISOR', 'DIRECCION NUEVA'),
      row(2, 'DIRECCION NUEVA', 'Dirección'),
      row(3, 'NUEVO SUPERVISOR', 'Supervisor', 'NUEVO SUPERVISOR', 'DIRECCION NUEVA NP LEG 2'),
      { ...row(5, 'NUEVO VENDEDOR', 'Vendedor', 'NUEVO SUPERVISOR', 'DIRECCION NUEVA'), legajo: '4', nomina: 'OTRA EMPRESA' },
      row(6, 'VENDEDOR SIN SUPERVISOR', 'Vendedor'),
      row(7, 'DEPENDIENTE SIN SUPERVISION', 'Vendedor', 'VENDEDOR SIN SUPERVISOR', 'DIRECCION NUEVA'),
    ];
    const hash = 'a'.repeat(64);
    await assert.rejects(reviewRosterBatch(db, uid(101), rows, hash), { status: 403 });
    const view = await reviewRosterBatch(db, uid(100), rows, hash);
    assert.deepEqual(view.summary, { ...view.summary, hires: 5, updates: 0, reactivations: 1, departures: 1,
      unchanged: 0, protected: 1, excluded: 0, errors: [] });
    assert.deepEqual(view.summary.incomplete.map(item => item.line), [6, 7]);
    assert.equal((await db.query('select count(*)::int as count from staff_members')).rows[0].count, 3);
    await assert.rejects(reviewRosterBatch(db, uid(100), rows, 'b'.repeat(64), view.token), { status: 409 });

    const approvals = [
      { line: 4, action: 'reactivate' }, ...[2,3,5].map(line => ({ line, action: 'hire' })),
      { id: uid(21), action:'terminate', date:'2026-01-01', reason:'Fixture' },
    ];
    await assert.rejects(reviewRosterBatch(db, uid(100), rows, hash, view.token), {status:400});
    await db.query('alter table hr_import_runs add constraint simulate_failure check (false)');
    await assert.rejects(reviewRosterBatch(db, uid(100), rows, hash, view.token, approvals), { code: '23514' });
    assert.equal((await db.query('select count(*)::int as count from staff_members')).rows[0].count, 3);
    assert.equal((await db.query('select count(*)::int as count from staff_status_events')).rows[0].count, 0);
    await db.query('alter table hr_import_runs drop constraint simulate_failure');

    await reviewRosterBatch(db, uid(100), rows, hash, view.token, approvals);
    const current = (await db.query(`select staff.id,seller.active,seller.id as seller_id,seller.termination_date,
      supervisor.full_name as supervisor,manager.full_name as manager from staff_members staff
      join sellers seller on seller.staff_member_id=staff.id join staff_members supervisor on supervisor.id=staff.responsible_staff_id
      join staff_members manager on manager.id=staff.effective_manager_staff_id where staff.id=$1`, [uid(20)])).rows[0];
    assert.deepEqual(current, { id: uid(20), active: true, seller_id: sale, termination_date: null,
      supervisor: 'NUEVO SUPERVISOR', manager: 'DIRECCION NUEVA' });
    assert.deepEqual((await db.query('select active from staff_members where id=$1', [uid(21)])).rows[0], { active: false });
    assert.deepEqual((await db.query('select role,team_id from profiles where id=$1', [uid(100)])).rows[0], { role: 'admin', team_id: null });
    assert.deepEqual((await db.query('select staff_member_id,event_type from staff_status_events')).rows,
      [{ staff_member_id: uid(21), event_type: 'termination' }]);
    assert.equal((await db.query('select seller_id from synthetic_sales')).rows[0].seller_id, sale);
    const transfer = (await db.query('select before_value,after_value from roster_change_log where entity_id=$1', [uid(20)])).rows[0];
    assert.equal(transfer.before_value.event, 'seller_transfer');
    assert.equal(transfer.before_value.active, false);
    assert.equal(transfer.before_value.manager_source, 'inherited');
    assert.equal(transfer.before_value.manager_staff_id, uid(21));
    assert.equal(transfer.after_value.manager_source, 'inherited');
    assert.equal(transfer.after_value.active, true);
    assert.ok(transfer.after_value.team_id);
    const supervisor = (await db.query(`select staff.id, staff.responsible_staff_id, manager.full_name as manager, team.id as team_id, seller.team_id as seller_team
      from staff_members staff join teams team on team.supervisor_staff_id=staff.id
      join sellers seller on seller.staff_member_id=staff.id join staff_members manager on manager.id=staff.responsible_staff_id where staff.dni='19000003'`)).rows;
    assert.equal(supervisor.length, 1);
    assert.notEqual(supervisor[0].responsible_staff_id, supervisor[0].id);
    assert.equal(supervisor[0].manager, 'DIRECCION NUEVA');
    assert.equal(supervisor[0].seller_team, supervisor[0].team_id);
    const incomplete = (await db.query(`select staff.active,staff.roster_incomplete_reason,seller.id as seller_id
      from staff_members staff left join sellers seller on seller.staff_member_id=staff.id
      where staff.dni in ('19000006','19000007') order by staff.dni`)).rows;
    assert.equal(incomplete.length, 0);
    await assert.rejects(reviewRosterBatch(db, uid(100), rows, hash, view.token, approvals), { status: 409 });
    const incompleteExisting = rows.map(entry => entry.line === 4 ? { ...entry, supervisor: '' } : entry);
    const pending = await reviewRosterBatch(db, uid(100), incompleteExisting, hash);
    assert.deepEqual(pending.summary.incomplete.map(item => item.line), [4, 6, 7]);
    await assert.rejects(reviewRosterBatch(db, uid(100), incompleteExisting, hash, pending.token,
      [{line:4, action:'update'}]), {status:409});
    // Seed a pre-existing incomplete record to retain coverage of the repair endpoint.
    await db.query("update staff_members set roster_incomplete_reason='fixture', responsible_staff_id=null where id=$1",[uid(20)]);
    const editEnvironment = {
      POSTGRES_URL: url!, CLOUDFLARE_HYPERDRIVE: 'true',
      SUPABASE_URL: 'https://supabase-fixture.invalid', SUPABASE_ANON_KEY: 'test-only',
    };
    const previousEnvironment = Object.fromEntries(Object.keys(editEnvironment).map(key => [key, process.env[key]]));
    Object.assign(process.env, editEnvironment);
    const getUser = t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
      assert.equal(String(input), 'https://supabase-fixture.invalid/auth/v1/user');
      return Response.json({ id: uid(100) });
    });
    try {
      const { default: updateResource } = await import('../../api/resource-update');
      let status = 0;
      let response: unknown;
      const res = { status(code: number) { status = code; return this; }, json(body: unknown) { response = body; return this; } };
      await updateResource({
        method: 'PATCH', headers: { authorization: 'Bearer fixture' },
        body: { id: uid(20), full_name: 'VENDEDOR HISTÓRICO', dni: '19000004', legajo: '4', employment_type: 'PDA',
          role_id: uid(3), active: true, responsible_staff_id: supervisor[0].id },
      }, res);
      assert.equal(status, 200, JSON.stringify(response));
      assert.deepEqual((await db.query('select roster_incomplete_reason from staff_members where id=$1', [uid(20)])).rows[0],
        { roster_incomplete_reason: null });
    } finally {
      getUser.mock.restore();
      for (const [key, previous] of Object.entries(previousEnvironment)) {
        if (previous === undefined) delete process.env[key];
        else process.env[key] = previous;
      }
    }
    assert.deepEqual((await db.query('select id,active from sellers where staff_member_id=$1', [uid(20)])).rows[0], { id: sale, active: true });
  } finally {
    await db.end();
  }
});
