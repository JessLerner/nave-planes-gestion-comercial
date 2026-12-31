import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Client } from 'pg';
import type { ApiRequest, ApiResponse } from '../../api/lib/http';
import { argentinaDate } from '../utils/commercialPeriod';

const connectionString = process.env.NAVE_TEST_DATABASE_URL;
const migration = (name: string) => readFile(new URL('../../supabase/migrations/'+name, import.meta.url), 'utf8');
const id = (n: number) => '00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const daysFrom = (n: number) => new Date(Date.parse(argentinaDate()+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);

test('calendario guarda fechas con permisos y las etapas congelan exclusivamente evidencia certificada', {
  skip: !connectionString && 'Requiere PostgreSQL local aislado.',
}, async () => {
  if (!connectionString) return;
  const url = new URL(connectionString);
  assert.ok(['127.0.0.1','localhost'].includes(url.hostname) && url.port === '54322');
  const db = new Client({connectionString});
  await db.connect();
  const [admin,supervisor,supervisorStaff,vendorStaff,team,seller,closed,active,run,rejected,first,second] =
    Array.from({length:12},(_,index)=>id(index+1));
  try {
    await db.query(`
      create role anon; create role authenticated; create role service_role;
      create table monthly_config (id uuid primary key default gen_random_uuid(), start_date date, end_date date,
        min_sales_for_advance integer, max_advance_amount numeric, advance_deadline date, default_team_target_per_seller integer);
      create table profiles (id uuid primary key, role text, staff_member_id uuid, team_id uuid, full_name text);
      create table hr_roles (id int primary key, app_role_mapping text, active boolean default true, creates_seller_record boolean default false);
      create table staff_members (id uuid primary key, role_id int, active boolean, responsible_staff_id uuid, effective_manager_staff_id uuid);
      create table teams (id uuid primary key, name text, supervisor_staff_id uuid, active boolean, is_sales_team boolean);
      create table sellers (id uuid primary key, team_id uuid, full_name text, staff_member_id uuid, active boolean);
      create table sales_operations (id uuid primary key, external_id text, source_sync_run_id uuid, source_updated_at timestamptz,
        seller_id uuid, team_id uuid, brand text, status text, operation_date date);
      create table source_sync_runs (id uuid primary key, source_key text, source_sheet text, imported_by text, run_status text, completed_at timestamptz);
      create table source_sync_errors (run_id uuid, source_key text);
      create table app_control_sale_receipts (run_id uuid, operation_id uuid, external_id text);
      create table parte_diario_submissions (sale_id uuid primary key, payload jsonb not null,
        operation_id uuid, confirmed_at timestamptz, team_id uuid, seller_id uuid);
      create table cantada_changes (operation_id uuid, target_date date, applied_at timestamptz);
      create table cantada_erasures (operation_id uuid, completed_at timestamptz);
      insert into hr_roles (id, app_role_mapping) values (1,'supervisor'),(2,null);
    `);
    await db.query(await migration('20261129180000_commercial_goal_revisions.sql'));
    await db.query(await migration('20261218180000_commercial_total_goals.sql'));
    await db.query(await migration('20261129190000_commercial_goal_stage_closures.sql'));
    await db.query("alter table staff_members add roster_incomplete_reason text, add roster_sells_in_own_team boolean default false; update hr_roles set creates_seller_record=true where id=2");
    await db.query(await migration('20261211235000_commercial_goals_exclude_supervision.sql'));
    await db.query(await migration('20261231190000_commercial_period_closure.sql'));
    await db.query(`insert into profiles values ($1,'admin',null,null,'Admin'),($2,'supervisor',$3,$4,'Supervisión')`,
      [admin,supervisor,supervisorStaff,team]);
    await db.query('insert into staff_members values ($1,1,true,null,null),($2,2,true,$1,null)',[supervisorStaff,vendorStaff]);
    await db.query("insert into teams values ($1,'Equipo',$2,true,true)",[team,supervisorStaff]);
    await db.query("insert into sellers values ($1,$2,'Vendedor',$3,true)",[seller,team,vendorStaff]);

    const env = { POSTGRES_URL: process.env.POSTGRES_URL, SUPABASE_URL: process.env.SUPABASE_URL,
      SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY, CLOUDFLARE_HYPERDRIVE: process.env.CLOUDFLARE_HYPERDRIVE };
    process.env.POSTGRES_URL = connectionString;
    process.env.SUPABASE_URL = 'https://auth.fixture.invalid';
    process.env.SUPABASE_ANON_KEY = 'fixture';
    process.env.CLOUDFLARE_HYPERDRIVE = 'true';
    try {
      const { default: calendar } = await import('../../api/commercial-calendar');
      const { liveCantadasQuery } = await import('../../api/lib/commercial-goal-stages');
      const oldFetch = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        assert.equal(input,'https://auth.fixture.invalid/auth/v1/user');
        const token = new Headers(init?.headers).get('Authorization');
        return token === 'Bearer admin' ? Response.json({id:admin})
          : token === 'Bearer supervision' ? Response.json({id:supervisor}) : new Response(null,{status:401});
      };
      async function request(input: ApiRequest) {
        let status = 200;
        let payload: any;
        const res: ApiResponse = { status(code) { status=code; return this; }, json(body) { payload=body; return this; } };
        await calendar(input,res);
        return {status,payload};
      }
      const post = (token: string, body: unknown) => request({method:'POST',headers:{authorization:'Bearer '+token},body});
      try {
        const edit = {id:active,start:daysFrom(-3),end:daysFrom(6),previousStart:daysFrom(-2),previousEnd:daysFrom(5)};
        const firstPeriod = {templateId:null,start:daysFrom(-2),end:daysFrom(5),advanceDeadline:daysFrom(4)};
        assert.equal((await post('supervision',firstPeriod)).status,403);
        const first = await post('admin',firstPeriod);
        assert.equal(first.status,200);
        assert.equal(first.payload.period.start,firstPeriod.start);
        assert.equal(first.payload.period.end,firstPeriod.end);
        assert.deepEqual(first.payload.period.parameters,
          {minSalesForAdvance:2,maxAdvanceAmount:'0.00',defaultTeamTargetPerSeller:0});
        await db.query('delete from monthly_config where id=$1',[first.payload.period.id]);
        await db.query(`insert into monthly_config
          (id,start_date,end_date,min_sales_for_advance,max_advance_amount,advance_deadline,default_team_target_per_seller)
          values ($1,$3,$4,2,310000,$4,4),($2,$5,$6,3,450000,$6,5)`,
          [closed,active,daysFrom(-15),daysFrom(-8),daysFrom(-2),daysFrom(5)]);

        assert.equal((await post('supervision',edit)).status,403);
        assert.equal((await post('admin',{id:closed,start:daysFrom(-15),end:daysFrom(7),previousStart:daysFrom(-15),previousEnd:daysFrom(-8)})).status,409);
        assert.equal((await post('admin',edit)).status,200);
        assert.equal((await post('admin',edit)).status,409);
        assert.equal((await post('admin',{templateId:active,start:daysFrom(6),end:daysFrom(10),advanceDeadline:daysFrom(9)})).status,409);
        const created = await post('admin',{templateId:active,start:daysFrom(7),end:daysFrom(14),advanceDeadline:daysFrom(12)});
        assert.equal(created.status,200);
        const after = await request({method:'GET',headers:{authorization:'Bearer supervision'}});
        assert.ok(after.payload.periods.some((period: {id:string}) => period.id===created.payload.period.id));
        assert.ok(after.payload.periods.every((period: object) => !('parameters' in period)));
        const copied = (await db.query('select min_sales_for_advance,max_advance_amount,default_team_target_per_seller,advance_deadline::text from monthly_config where id=$1',
          [created.payload.period.id])).rows[0];
        assert.deepEqual(copied,{min_sales_for_advance:3,max_advance_amount:'450000',default_team_target_per_seller:5,advance_deadline:daysFrom(12)});
        const future = { id: created.payload.period.id, previousStart: daysFrom(7), previousEnd: daysFrom(14) };
        assert.equal((await post('admin',{ ...future, action:'close', closeDate:daysFrom(0) })).status,409);
        const edited = await post('admin',{ ...future, start:daysFrom(7), end:daysFrom(15),
          previousAdvanceDeadline:daysFrom(12), advanceDeadline:daysFrom(13), exclusions:[daysFrom(8)] });
        assert.equal(edited.status,200);
        assert.equal(edited.payload.period.advanceDeadline,daysFrom(13));
        assert.deepEqual(edited.payload.period.exclusions,[daysFrom(8)]);

        const readAdmin = await request({method:'GET',headers:{authorization:'Bearer admin'}});
        assert.deepEqual(readAdmin.payload.periods.find((period: {id:string}) => period.id===created.payload.period.id).parameters,
          {minSalesForAdvance:3,maxAdvanceAmount:'450000.00',defaultTeamTargetPerSeller:5});
        const custom = {minSalesForAdvance:0,maxAdvanceAmount:'12500.75',defaultTeamTargetPerSeller:4};
        const newDates = {start:daysFrom(16),end:daysFrom(20),advanceDeadline:daysFrom(19)};
        for (const parameters of [
          {...custom,maxAdvanceAmount:'1.001'}, {...custom,maxAdvanceAmount:'1000000000000'},
          {...custom,minSalesForAdvance:-1}, {...custom,defaultTeamTargetPerSeller:2147483648},
        ]) {
          assert.equal((await post('admin',{...newDates,parameters})).status,400);
        }
        const manual = await post('admin',{...newDates,parameters:custom});
        assert.equal(manual.status,200);
        assert.deepEqual(manual.payload.period.parameters,custom);
        const altered = {...custom,maxAdvanceAmount:'0.00'};
        const updateParameters = {id:manual.payload.period.id,start:newDates.start,end:newDates.end,
          previousStart:newDates.start,previousEnd:newDates.end,parameters:altered,previousParameters:custom};
        assert.equal((await post('supervision',updateParameters)).status,403);
        const modified = await post('admin',updateParameters);
        assert.equal(modified.status,200);
        assert.deepEqual(modified.payload.period.parameters,altered);
        assert.equal((await post('admin',updateParameters)).status,409);
        const fromTemplate = await post('admin',{templateId:manual.payload.period.id,parameters:custom,
          start:daysFrom(21),end:daysFrom(25),advanceDeadline:daysFrom(24)});
        assert.equal(fromTemplate.status,200);
        assert.deepEqual(fromTemplate.payload.period.parameters,custom);
      } finally { globalThis.fetch = oldFetch; }

      await db.query(await migration('20261226062000_commercial_manager_team_goals.sql'));
      const manager=id(31), managerStaff=id(32), outsider=id(33), outsiderStaff=id(34);
      await db.query("insert into hr_roles(id,app_role_mapping) values(3,'gerente')");
      await db.query('insert into staff_members(id,role_id,active) values($1,3,true),($2,3,true)',[managerStaff,outsiderStaff]);
      await db.query("insert into profiles values($1,'gerente',$2,null,'Gerencia'),($3,'gerente',$4,null,'Gerencia ajena')",[manager,managerStaff,outsider,outsiderStaff]);
      await db.query('update staff_members set effective_manager_staff_id=$1 where id=$2',[managerStaff,supervisorStaff]);
      const direct = (actor: string) => db.query("select naveplan_private.write_commercial_total_goal($1,$2,$3,'manager',17,null,null)",[actor,active,team]);
      await assert.rejects(()=>direct(outsider),{code:'42501'});
      await assert.rejects(()=>direct(supervisor),{code:'42501'});
      await direct(manager);
      const assigned = await db.query('select kind,value from naveplan_private.read_commercial_total_goals($1,$2)',[supervisor,active]);
      assert.deepEqual(assigned.rows,[{kind:'manager',value:17}]);
      const { rows: [{ oldRevision }] } = await db.query(`insert into naveplan_private.commercial_goal_revisions
        (period_id,period_end,kind,brand,recipient_id,recipient_name,value,actor_id)
        values ($1,$2,'official_brand','Fiat',$3,'Marca',5,$4) returning id as "oldRevision"`,
        [active,daysFrom(-1),id(0),admin]);
      const extension = await db.query("select naveplan_private.write_commercial_goal($1,$2,'official_brand','Fiat',$3,6,$4) as id",
        [admin,active,id(0),oldRevision]);
      assert.notEqual(extension.rows[0].id,oldRevision);
      await assert.rejects(() => db.query("select naveplan_private.capture_commercial_goal_stage($1,'cantadas',1,'fixture')",
        [extension.rows[0].id]),{code:'55000'});

      const key = (n: number) => 'app_control_operaciones:id_ventas:'+id(n);
      await db.query(`insert into source_sync_runs values
        ($1,'app_control_operaciones:id_ventas','ID Ventas','sync-app-control-sales','completed',now()-interval '1 hour'),
        ($2,'app_control_operaciones:id_ventas','ID Ventas','sync-app-control-sales','completed_with_errors',now())`,[run,rejected]);
      await db.query(`insert into sales_operations values
        ($1,$2,$3,now(),$4,$5,'Fiat','pending_scoring',$6),
        ($7,$8,$3,now(),$4,$5,'Fiat','pending_scoring',$6),
        (gen_random_uuid(),'manual',$3,now(),$4,$5,'Fiat','pending_scoring',$6)`,
        [first,key(21),run,seller,team,daysFrom(0),second,key(22)]);
      await db.query('insert into app_control_sale_receipts values ($1,$2,$3),($1,$4,$5)',[run,first,key(21),second,key(22)]);
      await db.query('insert into source_sync_errors values ($1,$2)',[rejected,key(22)]);
      const nativeRun=id(25), nativeOperation=id(26), nativeSale=id(27);
      await db.query("insert into source_sync_runs values ($1,'app_control_operaciones:id_ventas','ID Ventas','nave-parte-diario','completed',now())",[nativeRun]);
      await db.query("insert into sales_operations values ($1,$2,$3,now(),$4,$5,'Fiat','pending_scoring',$6)",
        [nativeOperation,key(27),nativeRun,seller,team,daysFrom(0)]);
      await db.query('insert into app_control_sale_receipts values ($1,$2,$3)',[nativeRun,nativeOperation,key(27)]);
      const readCantadas=async ()=>(await db.query(liveCantadasQuery,[supervisor,daysFrom(-3),daysFrom(0)])).rows;
      assert.deepEqual(await readCantadas(),[{brand:'Fiat',team_id:team,seller_id:seller,count:1}]);
      await db.query("insert into parte_diario_submissions (sale_id,payload,operation_id,confirmed_at,team_id,seller_id,commercial_period_id)\n" +
        "values($1,jsonb_build_object('fecha',$2::text),$3,now(),$4,$5,$6)", [nativeSale,daysFrom(0),nativeOperation,team,seller,active]);
      assert.deepEqual(await readCantadas(),[{brand:'Fiat',team_id:team,seller_id:seller,count:2}]);
      const destinationTeam=id(28);
      await db.query("insert into teams values ($1,'Equipo nuevo',null,true,true)",[destinationTeam]);
      await db.query('update sales_operations set source_sync_run_id=$1 where id=$2',[run,nativeOperation]);
      await db.query('insert into app_control_sale_receipts values($1,$2,$3)',[run,nativeOperation,key(27)]);
      await db.query('update sellers set team_id=$1 where id=$2',[destinationTeam,seller]);
      assert.deepEqual(await readCantadas(),[{brand:'Fiat',team_id:team,seller_id:null,count:1}]);
      await db.query('update sellers set team_id=$1 where id=$2',[team,seller]);

      const supervisorSeller=id(23), supervisorSale=id(24);
      await db.query('update staff_members set roster_sells_in_own_team=true where id=$1',[supervisorStaff]);
      await db.query("insert into sellers values ($1,$2,'Supervisión comercial',$3,true)",[supervisorSeller,team,supervisorStaff]);
      await db.query("insert into sales_operations values ($1,$2,$3,now(),$4,$5,'Fiat','pending_scoring',$6)",
        [supervisorSale,key(24),run,supervisorSeller,team,daysFrom(0)]);
      await db.query('insert into app_control_sale_receipts values ($1,$2,$3)',[run,supervisorSale,key(24)]);
      const teamCounts=(await db.query(liveCantadasQuery,[supervisor,daysFrom(-3),daysFrom(0)])).rows;
      assert.equal(teamCounts.length,2);
      assert.deepEqual(teamCounts.find(row=>row.seller_id===null),{brand:'Fiat',team_id:team,seller_id:null,count:1});

      const { rows: [{ revision }] } = await db.query(`insert into naveplan_private.commercial_goal_revisions
        (period_id,period_end,kind,brand,recipient_id,recipient_name,value,actor_id)
        values ($1,$2,'official_brand','Fiat',$3,'Marca',5,$4) returning id as revision`,
        [closed,daysFrom(-8),id(0),admin]);
      const capture=(count:number)=>db.query("select naveplan_private.capture_commercial_goal_stage($1,'cantadas',$2,'fixture-certificado')",[revision,count]);
      await capture(0);
      await capture(0);
      await assert.rejects(()=>capture(1),{code:'55000'});
      await assert.rejects(()=>db.query('update naveplan_private.commercial_goal_stage_closures set result=8'),{code:'55000'});
      assert.deepEqual((await db.query('select result from naveplan_private.commercial_goal_stage_closures')).rows,[{result:0}]);

      globalThis.fetch = async (_input, init) => Response.json({
        id: new Headers(init?.headers).get('Authorization') === 'Bearer admin' ? admin : supervisor,
      });
      try {
        const historic = { id: active, previousStart: daysFrom(-3), previousEnd: daysFrom(6) };
        const close = { ...historic, action:'close', closeDate:daysFrom(0) };
        await db.query('insert into parte_diario_submissions(sale_id,payload,commercial_period_id) values($1,jsonb_build_object(\'fecha\',$2::text),$3)',
          [id(48),daysFrom(-2),active]);
        assert.equal((await post('admin',{...historic,start:daysFrom(-1),end:daysFrom(6)})).status,409);
        assert.equal((await post('supervision',close)).status,403);
        await db.query('insert into cantada_changes values($1,null,null)',[first]);
        assert.equal((await post('admin',close)).status,409);
        await db.query('update cantada_changes set applied_at=now()');
        const saved = await post('admin',close);
        assert.equal(saved.status,200);
        assert.equal(saved.payload.period.end,daysFrom(0));
        assert.equal(saved.payload.period.closed,true);
        assert.equal((await post('admin',close)).status,409);
        assert.equal((await post('admin',{ ...historic,start:daysFrom(-3),end:daysFrom(6) })).status,409);
        const history = await request({method:'GET',headers:{authorization:'Bearer supervision'}});
        assert.equal(history.payload.periods.find((period: {id:string})=>period.id===active).closed,true);
        await assert.rejects(()=>db.query(`insert into naveplan_private.commercial_goal_revisions
          (period_id,period_end,kind,brand,recipient_id,recipient_name,value,actor_id)
          values ($1,$2,'official_brand','Fiat',$3,'Marca',7,$4)`,[active,daysFrom(0),id(0),admin]),{code:'55000'});
        await assert.rejects(()=>db.query(`insert into public.monthly_config
          (start_date,end_date,min_sales_for_advance,max_advance_amount,advance_deadline,default_team_target_per_seller)
          values ($1,$2,2,0,$2,0)`,[daysFrom(0),daysFrom(2)]),{code:'23P01'});
        assert.equal((await db.query('select count(*)::integer as count from sales_operations')).rows[0].count,5);
        assert.equal((await db.query('select value from naveplan_private.commercial_goal_revisions where id=$1',[extension.rows[0].id])).rows[0].value,6);
      } finally { globalThis.fetch = oldFetch; }
    } finally {
      for (const [key,value] of Object.entries(env)) {
        if (value === undefined) delete process.env[key]; else process.env[key]=value;
      }
    }
  } finally { await db.end(); }
});
