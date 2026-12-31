import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import { commercialGoalReadQuery } from '../../api/commercial-goals';

const connectionString = process.env.NAVE_TEST_DATABASE_URL;
const migration = new URL('../../supabase/migrations/20261129180000_commercial_goal_revisions.sql', import.meta.url);
const uuid = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

test('objetivos persistentes: permisos, revisiones, concurrencia optimista y cierre', {
  skip: !connectionString && 'Requiere PostgreSQL local aislado.',
}, async () => {
  if (!connectionString) return;
  const url = new URL(connectionString);
  assert.ok(['127.0.0.1','localhost'].includes(url.hostname) && url.port === '54322');
  const db = new Client({connectionString});
  const [admin, director, manager, otherManager, supervisor, inactive, managerStaff, otherStaff, supervisorStaff,
    team, teammate, seller, otherSeller, period, closedPeriod, outsider] = Array.from({ length: 16 }, (_, i) => uuid(i+1));
  await db.connect();
  try {
    await db.query(`begin;
      create role anon; create role authenticated; create role service_role;
      create table public.monthly_config (id uuid primary key, start_date date, end_date date, commercial_closed_at timestamptz);
      create table public.profiles (id uuid primary key, role text, staff_member_id uuid, team_id uuid, full_name text);
      create table public.hr_roles (id integer primary key, app_role_mapping text);
      create table public.staff_members (id uuid primary key, role_id integer, active boolean,
        responsible_staff_id uuid, effective_manager_staff_id uuid);
      create table public.teams (id uuid primary key, name text, supervisor_staff_id uuid, active boolean, is_sales_team boolean);
      create table public.sellers (id uuid primary key, team_id uuid, full_name text, staff_member_id uuid, active boolean);
      insert into hr_roles values (1,'gerente'),(2,'supervisor'),(3,null);
    `);
    await db.query(await readFile(migration, 'utf8'));
    await db.query(`insert into monthly_config values
      ($1, (now() at time zone 'America/Argentina/Buenos_Aires')::date-2,
           (now() at time zone 'America/Argentina/Buenos_Aires')::date+2),
      ($2, (now() at time zone 'America/Argentina/Buenos_Aires')::date-10,
           (now() at time zone 'America/Argentina/Buenos_Aires')::date-5)`, [period, closedPeriod]);
    await db.query(`insert into staff_members values
      ($1,1,true,null,null),($2,1,true,null,null),($3,2,true,$1,$1),
      ($4,3,true,$3,$1),($5,3,true,$3,$2),($6,2,false,null,null)`,
      [managerStaff, otherStaff, supervisorStaff, teammate, otherSeller, inactive]);
    await db.query(`insert into profiles values
      ($1,'admin',null,null,'Admin'),($2,'direccion',null,null,'Dirección'),
      ($3,'gerente',$4,null,'Gerencia'),($5,'gerente',$6,null,'Otra gerencia'),
      ($7,'supervisor',$8,$9,'Supervisión'),($10,'supervisor',$10,$9,'Inactivo'),
      ($11,'rrhh',null,null,'Fuera de alcance')`,
      [admin,director,manager,managerStaff,otherManager,otherStaff,supervisor,supervisorStaff,team,inactive,outsider]);
    await db.query(`insert into teams values ($1,'Equipo', $2, true, true)`,[team,supervisorStaff]);
    await db.query(`insert into sellers values ($1,$2,'Persona A',$3,true),($4,$2,'Persona B',$4,true)`,
      [seller,team,teammate,otherSeller]);

    const write = async (who: string, kind: string, recipient: string, value: number, rev: string|null = null, p = period) =>
      (await db.query('select naveplan_private.write_commercial_goal($1,$2,$3,$4,$5,$6,$7)::text id',
        [who,p,kind,'Fiat',recipient,value,rev])).rows[0].id as string;
    const dualSeller = uuid(17);
    await db.query("insert into sellers values ($1,$2,'Supervisión comercial',$3,true)",[dualSeller,team,supervisorStaff]);
    const legacy = await write(supervisor,'assigned_seller',dualSeller,3);
    await db.query(`
      alter table hr_roles add active boolean default true, add creates_seller_record boolean default false;
      update hr_roles set creates_seller_record=true where id=3;
      alter table staff_members add roster_incomplete_reason text, add roster_sells_in_own_team boolean default false;
      update staff_members set roster_sells_in_own_team=true where role_id=2;
    `);
    await db.query(await readFile(new URL('../../supabase/migrations/20261211235000_commercial_goals_exclude_supervision.sql', import.meta.url),'utf8'));
    const denied = async (execute: () => Promise<unknown>, code: string) => {
      await db.query('savepoint expected_failure');
      await assert.rejects(execute, { code });
      await db.query('rollback to savepoint expected_failure');
      await db.query('release savepoint expected_failure');
    };
    await denied(() => write(supervisor,'assigned_seller',dualSeller,8,legacy), '42501');
    await denied(() => write(manager,'suggested_seller',dualSeller,8), '42501');
    await db.query(await readFile(new URL('../../supabase/migrations/20261229120000_commercial_seller_total.sql', import.meta.url), 'utf8'));
    const futurePeriod = uuid(18);
    await db.query(`insert into monthly_config(id,start_date,end_date) values
      ($1, (now() at time zone 'America/Argentina/Buenos_Aires')::date+3,
           (now() at time zone 'America/Argentina/Buenos_Aires')::date+30)`,[futurePeriod]);
    const writeTotal = (actor: string, revision: string | null = null, goalPeriod = period) => db.query(
      "select naveplan_private.write_commercial_goal($1,$2,'assigned_seller','__seller_total__',$3,6,$4)::text as id",
      [actor, goalPeriod, seller, revision]);
    await denied(() => writeTotal(supervisor, null, futurePeriod), '55000');
    await denied(() => writeTotal(manager), '42501');
    const totalId = (await writeTotal(supervisor)).rows[0].id;
    assert.equal((await writeTotal(supervisor, totalId)).rows[0].id, totalId);
    const managerTotal = (await db.query(commercialGoalReadQuery, [manager, period])).rows[0].history;
    assert.ok(managerTotal.some((row: { id: string; value: number }) => row.id === totalId && row.value === 6));
    const official = await write(admin,'official_brand',uuid(0),35);
    await write(director,'official_brand',uuid(0),40,official);
    await write(manager,'ideal_team',team,10);
    await denied(() => write(otherManager,'ideal_team',team,15), '42501');
    await denied(() => write(inactive,'assigned_seller',seller,5), '42501');
    await denied(() => write(outsider,'official_brand',uuid(0),100), '42501');
    await denied(() => write(manager,'assigned_seller',seller,5), '42501');
    await denied(() => write(manager,'suggested_seller',otherSeller,2), '42501');
    await denied(() => write(supervisor,'suggested_seller',seller,2), '42501');
    await write(manager,'suggested_seller',seller,5);
    await write(otherManager,'suggested_seller',otherSeller,8);
    const first = await write(supervisor,'assigned_seller',seller,0);
    const second = await write(supervisor,'assigned_seller',seller,4,first);
    assert.equal(await write(supervisor,'assigned_seller',seller,4,second), second);
    await write(supervisor,'assigned_seller',otherSeller,7);
    await denied(() => write(supervisor,'assigned_seller',seller,2,first), '40001');
    await denied(() => write(supervisor,'assigned_seller',seller,2,null,closedPeriod), '55000');

    const history = (await db.query(`select value, previous_value, actor_id, manager_staff_id, changed_at is not null as dated
      from naveplan_private.commercial_goal_revisions where kind='assigned_seller' and brand='Fiat' and recipient_id=$1 order by id`,[seller])).rows;
    assert.deepEqual(history, [
      {value:0, previous_value:null, actor_id:supervisor, manager_staff_id:managerStaff, dated:true},
      {value:4, previous_value:0, actor_id:supervisor, manager_staff_id:managerStaff, dated:true},
    ]);
    const read = async (who: string) => (await db.query(commercialGoalReadQuery,[who,period])).rows[0];
    const supervisorReport = await read(supervisor);
    assert.equal(supervisorReport.authorized,true);
    assert.ok(!supervisorReport.targets.some((row: {recipient_id:string}) => row.recipient_id===dualSeller));
    assert.ok(!(await read(admin)).history.some((row: {recipient_id:string}) => row.recipient_id===dualSeller));
    assert.ok(supervisorReport.history.some((row: {kind: string; value: number}) => row.kind === 'official_brand' && row.value === 40));
    assert.ok(supervisorReport.history.some((row: {kind: string; value: number}) => row.kind === 'suggested_seller' && row.value === 5));
    assert.deepEqual(supervisorReport.targets.filter((row: {editable: boolean}) => row.editable).map((row: {kind: string}) => row.kind),
      ['assigned_seller','assigned_seller']);
    const managerReport = await read(manager);
    assert.ok(!managerReport.history.some((row: {recipient_id: string}) => row.recipient_id === otherSeller));
    assert.equal((await read(outsider)).authorized,false);
    const permissions = (await db.query(`select
      has_function_privilege('authenticated', 'naveplan_private.write_commercial_goal(uuid,uuid,text,text,uuid,integer,bigint)', 'execute') as client_write,
      has_table_privilege('anon','naveplan_private.commercial_goal_revisions','select') as anonymous_read`)).rows[0];
    assert.deepEqual(permissions, {client_write:false, anonymous_read:false});

    await db.query('update monthly_config set commercial_closed_at=now() where id=$1',[period]);
    const explicitClosure = await read(supervisor);
    assert.equal(explicitClosure.periods.find((row: { id: string }) => row.id === period).open,false);
    assert.ok(!explicitClosure.targets.some((row: { editable: boolean }) => row.editable));
    assert.ok(explicitClosure.history.some((row: { id: string; value: number }) => row.id===second && row.value===4));
    const withoutActive = (await db.query(commercialGoalReadQuery,[supervisor,null])).rows[0];
    assert.equal(withoutActive.periodId,null);
    await db.query(`update monthly_config set end_date=(now() at time zone 'America/Argentina/Buenos_Aires')::date-1 where id=$1`,[period]);
    await db.query('update staff_members set effective_manager_staff_id=$1 where id=$2',[otherStaff,teammate]);
    await denied(() => write(supervisor,'assigned_seller',seller,9,second),'55000');
    assert.ok((await read(supervisor)).history.some((row: {id:string; value:number}) => row.id===legacy && row.value===3));
    const frozen = (await db.query(`select value, manager_staff_id from naveplan_private.commercial_goal_revisions
       where id=$1`,[second])).rows[0];
    assert.deepEqual(frozen,{value:4,manager_staff_id:managerStaff});
    await denied(() => db.query('update naveplan_private.commercial_goal_revisions set value=9 where id=$1',[second]),'55000');
    await denied(() => db.query('delete from naveplan_private.commercial_goal_revisions where id=$1',[second]),'55000');
    assert.ok(!(await read(supervisor)).targets.some((row: {editable: boolean}) => row.editable));
  } finally {
    await db.query('rollback').finally(() => db.end());
  }
});
