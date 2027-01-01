import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from 'pg';
import { commercialPerformanceQuery, globalCantadasQuery } from '../../api/commercial-performance';

const connectionString = process.env.NAVE_TEST_DATABASE_URL;

test('traslado, excepción, supervisión e histórico conservan su alcance comercial', {
  skip: !connectionString && 'Requiere NAVE_TEST_DATABASE_URL en PostgreSQL local.',
}, async () => {
  if (!connectionString) return;
  const url = new URL(connectionString);
  assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.port === '54322',
    'La prueba sólo admite el PostgreSQL local documentado.');
  const db = new Client({ connectionString });
  const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
  const [managerA, managerB, supervisorA, supervisorB, transferred, exception, teamA, teamB, sellerA, sellerB] =
    Array.from({ length: 10 }, (_, index) => id(index + 1));

  await db.connect();
  try {
    await db.query('begin');
    await db.query(`
      create temporary table hr_roles (id integer primary key, app_role_mapping text, active boolean, creates_seller_record boolean, name text);
      create temporary table staff_members (id uuid primary key, role_id integer, full_name text,
        active boolean, effective_manager_staff_id uuid, roster_incomplete_reason text, roster_sells_in_own_team boolean default false);
      create temporary table teams (id uuid primary key, name text, active boolean,
        is_sales_team boolean, supervisor_staff_id uuid, target_override integer);
      create temporary table sellers (id uuid primary key, team_id uuid, full_name text,
        individual_target integer, active boolean, staff_member_id uuid);
      create temporary table sales_operations (team_id uuid, seller_id uuid, brand text,
        operation_date date, status text, total_collected numeric, scoring_status text, scoring_notes text);
      insert into hr_roles values (1, 'gerente',true,false), (2, 'supervisor',true,false), (3, null,true,true), (4,null,true,false), (5,null,false,true);
      update hr_roles set name='Vendedor' where id=3;
    `);
    await db.query(`
      insert into staff_members (id,role_id,full_name,active,effective_manager_staff_id) values ($1,1,'Gerencia A',true,null), ($2,1,'Gerencia B',true,null),
        ($3,2,'Supervisión A',true,$1), ($4,2,'Supervisión B',true,$2),
        ($5,3,'Persona trasladada',true,$2), ($6,3,'Excepción individual',true,$2)
    `, [managerA, managerB, supervisorA, supervisorB, transferred, exception]);
    await db.query(`insert into teams values ($1,'Equipo A',true,true,$2,6), ($3,'Equipo B',true,true,$4,8)`,
      [teamA, supervisorA, teamB, supervisorB]);
    await db.query(`insert into sellers values ($1,$2,'Persona trasladada',null,true,$3),
      ($4,$5,'Excepción individual',4,true,$6)`, [sellerA, teamB, transferred, sellerB, teamA, exception]);
    await db.query(`insert into sales_operations values
      ($1,$2,'Fiat','2026-11-03','pending_scoring'),
      ($1,$3,'Fiat','2026-11-11','pending_scoring'),
      ($1,$3,'Fiat','2026-11-11','caido'),
      ($1,$3,'Fiat','2026-10-31','pending_scoring'),
      ($1,null,'Fiat','2026-11-12','pending_scoring')`, [teamA, sellerA, sellerB]);

    await db.query(`alter table sales_operations add external_id text, add cantada_source jsonb, add id uuid default gen_random_uuid();
      create temporary table roster_change_log(id integer generated always as identity, entity_type text, entity_id uuid, after_value jsonb, created_at timestamptz);
      create temporary table monthly_config(start_date date,end_date date);
      create temporary table parte_diario_submissions(sale_id uuid, operation_id uuid, confirmed_at timestamptz, team_id uuid, seller_id uuid, payload jsonb);
    `);
    const query = commercialPerformanceQuery.replaceAll('public.', 'pg_temp.');
    const read = async (role: string, actor: string | null, teams: string[], staff: string[], open: boolean, currentRoster = false, rosterMode: string | null = null) =>
      (await db.query(query, [teams, role, actor, staff, '2026-11-01', '2026-11-30', open, currentRoster, rosterMode])).rows[0];

    const zeroSeller = id(99);
    const zeroStaff = id(98);
    await db.query("insert into staff_members(id,role_id,full_name,active) values($1,3,'Sin ventas',true)",[zeroStaff]);
    await db.query("insert into sellers values($1,$2,'Sin ventas',null,true,$3)",[zeroSeller,teamA,zeroStaff]);
    await db.query(`
      insert into roster_change_log(entity_type,entity_id,after_value,created_at)
      values ('staff_member',$1,jsonb_build_object('team_id',$2::uuid,'supervisor_staff_id',$3::uuid,
        'role_id',3,'active',true,'incomplete',null),'2026-11-20'),
        ('staff_member',$1,jsonb_build_object('active',false),'2026-12-01 05:00:00+00')
    `,[zeroStaff,teamA,supervisorA]);
    for (const mode of ['future','historical']) {
      const lookup = await read('supervisor',supervisorA,[teamA],[supervisorA,zeroStaff],false,false,mode);
      assert.ok(lookup.sellers.some((row: { id: string }) => row.id === zeroSeller));
      assert.ok(!lookup.sales.some((row: { seller_id: string }) => row.seller_id === zeroSeller));
      const foreign = await read('supervisor',supervisorB,[teamB],[supervisorB,zeroStaff],false,false,mode);
      assert.ok(!foreign.sellers.some((row: { id: string }) => row.id === zeroSeller));
    }

    const additional = Array.from({length: 12}, (_, index) => id(100 + index));
    await db.query(`
      insert into staff_members(id,role_id,full_name,active)
      select staff_id,3,'Integrante del padrón',true from unnest($1::uuid[]) as members(staff_id);
    `,[additional]);
    await db.query(`
      insert into sellers(id,team_id,full_name,active,staff_member_id)
      select staff_id,$2,'Integrante del padrón',true,staff_id from unnest($1::uuid[]) as members(staff_id);
    `,[additional,teamA]);
    await db.query(`
      insert into roster_change_log(entity_type,entity_id,after_value,created_at)
      select 'staff_member',staff_id,jsonb_build_object('team_id',$2::uuid,'supervisor_staff_id',$3::uuid,
        'role_id',3,'active',true,'incomplete',null),'2026-11-20'
      from unnest($1::uuid[]) as members(staff_id);
    `,[[exception,...additional],teamA,supervisorA]);
    const historical = await read('supervisor',supervisorA,[teamA],[supervisorA,zeroStaff,exception,...additional],false,false,'historical');
    assert.equal(historical.sellers.length,14);
    assert.equal(historical.sellers.filter((row: { id: string }) => row.id === sellerB).length,1);
    assert.equal(historical.sales.find((row: { seller_id: string }) => row.seller_id === sellerB)?.count,1);

    const fromA = await read('gerente', managerA, [teamA], [supervisorA], true);
    assert.deepEqual(fromA.sales, []);
    const fromB = await read('gerente', managerB, [teamB], [supervisorB, transferred, exception], true);
    assert.deepEqual(fromB.sales.sort((a: { team_id: string }, b: { team_id: string }) =>
      a.team_id.localeCompare(b.team_id)), [
      { team_id: teamB, seller_id: sellerA, brand: 'Fiat', count: 1 },
      { team_id: 'exception', seller_id: sellerB, brand: 'Fiat', count: 1 },
    ]);
    assert.ok(!fromB.teams.some((team: { id: string }) => team.id === teamA));

    const supervision = await read('supervisor', supervisorA, [teamA], [supervisorA, exception], true);
    assert.deepEqual(supervision.sales, [{ team_id: teamA, seller_id: sellerB, brand: 'Fiat', count: 1 }]);
    const adminOpen = await read('admin', null, [teamA, teamB], [transferred, exception], true);
    assert.equal(adminOpen.sales.length, 2, 'No atribuir ventas sin vendedor vigente al equipo histórico');
    const withoutCalendar = await read('supervisor', supervisorB, [teamB], [supervisorB, transferred], false, true);
    assert.deepEqual(withoutCalendar.sales, []);
    assert.deepEqual(withoutCalendar.sellers, []);
    assert.deepEqual(withoutCalendar.current_roster, [{ id: sellerA, team_id: teamB, name: 'Persona trasladada' }]);
    const closed = await read('admin', null, [teamA, teamB], [transferred, exception], false);
    assert.deepEqual(closed.current_roster, []);
    assert.equal(closed.sales.length, 3);
    assert.ok(closed.sales.every((sale: { team_id: string; count: number }) => sale.team_id === teamA && sale.count === 1));
    const [support, disabledJob, incomplete, inactive, dualSeller] = Array.from({ length: 5 }, (_, index) => id(index + 11));
    await db.query(`insert into staff_members (id,role_id,full_name,active,effective_manager_staff_id,roster_incomplete_reason)
      values ($1,4,'Administración',true,$5,null), ($2,5,'Cargo deshabilitado',true,$5,null),
             ($3,3,'Legajo incompleto',true,$5,'Sin responsable'), ($4,3,'Legajo inactivo',false,$5,null)`, [support,disabledJob,incomplete,inactive,managerB]);
    for (const person of [support, disabledJob, incomplete, inactive, supervisorB]) {
      await db.query('insert into sellers values ($1,$2,($1::uuid)::text,null,true,$3)', [person === supervisorB ? dualSeller : person,teamB,person]);
    }
    const staff = [supervisorB, transferred, exception, support, disabledJob, incomplete, inactive];
    const mixed = () => read('gerente', managerB, [teamB], staff, true);
    assert.deepEqual((await mixed()).sellers.map((seller: { id: string }) => seller.id).sort(), [sellerA,sellerB].sort());
    await db.query("insert into sales_operations values ($1,$2,'Fiat','2026-11-12','pending_scoring')",[teamB,dualSeller]);
    assert.ok(!(await mixed()).sales.some((sale: { seller_id: string | null }) => sale.seller_id===null));
    await db.query('update staff_members set roster_sells_in_own_team=true where id=$1',[supervisorB]);
    assert.deepEqual((await mixed()).sellers.map((seller: { id: string }) => seller.id).sort(), [sellerA,sellerB].sort());
    assert.deepEqual((await mixed()).sales.find((sale: { seller_id: string | null }) => sale.seller_id===null),
      {team_id:teamB,seller_id:null,brand:'Fiat',count:1});
    assert.equal((await mixed()).overview, null);
    await db.query('update sales_operations set total_collected=case when seller_id=$1 then 100 when seller_id=$2 then 200 else 0 end', [dualSeller, sellerA]);
    const summary = (await read('admin', null, [teamA, teamB], staff, true)).overview;
    assert.deepEqual(summary.roster, {active:3, covered:2, incomplete:1, uncovered:0});
    assert.equal(summary.ticket, 150);
    assert.equal(summary.priced, 2);
    assert.deepEqual(summary.daily.map((row: { units: number }) => row.units), [1, 1, 1]);
    const withoutOfficialPeriod = await read('admin',null,[teamA,teamB],staff,false,true);
    assert.ok(!withoutOfficialPeriod.current_roster.some((seller: { id: string }) => seller.id===dualSeller));
    await db.query('update sellers set team_id=$1 where id=$2',[teamA,dualSeller]);
    assert.ok(!(await mixed()).sales.some((sale: { seller_id: string | null }) => sale.seller_id===null));
    await db.query('delete from sales_operations where seller_id=$1',[dualSeller]);
    await db.query('update staff_members set role_id=4 where id=$1',[transferred]);
    const afterRoleChange = await mixed();
    assert.ok(!afterRoleChange.sellers.some((seller: { id: string }) => seller.id===sellerA));
    assert.ok(!afterRoleChange.sales.some((sale: { seller_id: string }) => sale.seller_id===sellerA));
    assert.deepEqual((await read('admin', null, [teamA,teamB], [transferred,exception], false)).sales, closed.sales);
    assert.ok(closed.teams.every((team: { manager: string | null; supervisor: string | null }) =>
      team.manager === null && team.supervisor === null));
    await db.query('update staff_members set role_id=3 where id=$1',[transferred]);
    await db.query('update sellers set team_id=$1 where id=$2',[teamB,dualSeller]);
    await db.query("insert into sales_operations (seller_id,brand,operation_date,status,external_id,cantada_source) values ($1,'Fiat','2026-11-13','pending_scoring','app_control_operaciones:id_ventas:fixture','{}'), ($2,'Fiat','2026-11-13','pending_scoring','app_control_operaciones:id_ventas:supervisor','{}'), ($1,'Fiat','2026-11-13','pending_scoring','otra-fuente','{}')",[sellerA,dualSeller]);
    const total = (rows: { count:number }[]) => rows.reduce((sum,row)=>sum+row.count,0);
    const fallback = await read('admin',null,[teamA,teamB],staff,false,true);
    assert.equal(total(fallback.sales),total(closed.sales)+2);
    assert.ok(fallback.sales.some((sale: {team_id:string; seller_id:string|null})=>sale.team_id===teamB&&sale.seller_id===null));
    const otherTeam = await read('supervisor',supervisorA,[teamA],staff,false,true);
    assert.ok(!otherTeam.sales.some((sale: {team_id:string})=>sale.team_id===teamB));
    await db.query("insert into monthly_config values ('2026-11-01','2026-11-30')");
    assert.equal(total((await read('admin',null,[teamA,teamB],staff,false)).sales),total(closed.sales));
    const destination = (open: boolean) => read('supervisor',supervisorB,[teamB],[supervisorB,transferred],open);
    const destinationBefore = new Map(await Promise.all([true,false].map(async open => [open,total((await destination(open)).cantadas)] as const)));
    const nativeSale=id(20), nativeOperation=id(21);
    await db.query("insert into sales_operations(id,team_id,seller_id,brand,operation_date,status,external_id) values ($1,$2,$3,'Fiat','2026-11-18','pending_scoring','app_control_operaciones:id_ventas:' || $4::text)",
      [nativeOperation,teamA,sellerA,nativeSale]);
    await db.query('insert into parte_diario_submissions values($1,$2,now(),$3,$4,null)',[nativeSale,nativeOperation,teamA,sellerA]);
    await db.query(`alter table sales_operations add cantada_state text;
      create temporary table app_control_sale_receipts(operation_id uuid, external_id text);
      insert into app_control_sale_receipts select id,external_id from sales_operations
      where operation_date='2026-11-18';
      update sales_operations set total_collected=240 where operation_date='2026-11-18';`);
    for (const open of [true,false]) {
      const origin = await read('supervisor',supervisorA,[teamA],[supervisorA,exception],open);
      assert.deepEqual(origin.cantadas,[{team_id:teamA,seller_id:null,brand:'Fiat',count:1}]);
      assert.deepEqual(origin.cantadasBreakdown,[{team_id:teamA,day:'2026-11-18',brand:'Fiat',units:1,priced:1,collected:240}]);
      assert.equal(total((await destination(open)).cantadas),destinationBefore.get(open));
    }
    const global = (await db.query(globalCantadasQuery.replaceAll('public.', 'pg_temp.'), ['2026-11-01','2026-11-30'])).rows[0];
    assert.equal(global.total,1);
    assert.deepEqual(global.breakdown,[{day:'2026-11-18',brand:'Fiat',units:1,priced:1,collected:240}]);
  } finally {
    await db.query('rollback').finally(() => db.end());
  }
});
