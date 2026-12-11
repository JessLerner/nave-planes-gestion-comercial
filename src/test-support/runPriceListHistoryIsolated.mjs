import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Client } from 'pg';
import { createTestHarness } from 'wrangler';

const url = new URL(process.env.NAVE_TEST_DATABASE_URL ?? '');
assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.port === '54322');
assert.equal(process.env.NAVE_TEST_DATABASE_ACKNOWLEDGE_ISOLATED, '1');
const db = new Client({ connectionString: url.toString() });
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [admin, manager, supervisor, other, v1, v2, item1, item2, doc, confirmation] = Array.from({ length: 10 }, (_, i) => id(i + 1));
const tokens = new Map(Object.entries({ admin, manager, supervisor, other }));
const auth = createServer((request, response) => {
  const actor = tokens.get(request.headers.authorization?.slice(7));
  if (request.url === '/auth/v1/user' && actor) {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: actor }));
  } else {
    response.writeHead(401).end();
  }
});
const sql = filename => readFile(new URL('../../supabase/migrations/' + filename, import.meta.url), 'utf8');
const baseline = [
  '20261031_033_price_lists_circulars.sql',
  '20261101_034_renault_upfront_stamp.sql',
  '20261101_035_backfill_renault_upfront_stamp.sql',
  '20261101_036_require_complete_price_list_segments.sql',
];
let worker;
async function request(role, status, body) {
  const response = await worker.fetch('/api/price-lists', {
    method: body ? 'POST' : 'GET',
    headers: { authorization: 'Bearer ' + role, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  assert.equal(response.status, status, role + ' ' + (body?.action ?? 'read') + ': ' + text);
  return JSON.parse(text);
}

function assertCommercialScope(payload, ids) {
  assert.deepEqual(payload.items.map(item => item.id).sort(), ids.sort());
  assert.deepEqual([...new Set(payload.segments.map(segment => segment.price_list_item_id))].sort(), ids);
  assert.doesNotMatch(JSON.stringify(payload), /cuota_1_value|surcharge_amount|subscription_value|original_filename|commercial_document_id|storage_path|"sources"/);
}

function assertHistoricalPlan(payload) {
  const item = payload.items.find(row => row.id === item1);
  assert.deepEqual([item.normal_1, item.normal_3, item.ultra], [null, null, null]);
}

try {
  await db.connect();
  assert.equal((await db.query("select to_regnamespace('auth') as auth")).rows[0].auth, null, 'Expected a fresh disposable database.');
  await db.query('begin');
  await db.query(`
    create schema auth; create schema storage;
    create role anon; create role authenticated;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create type public.app_role as enum ('direccion','admin','gerente','supervisor','rrhh');
    create table public.staff_members(id uuid primary key,full_name text,active boolean);
    create table public.profiles(id uuid primary key references auth.users,full_name text,role public.app_role,staff_member_id uuid references public.staff_members);
    create table public.teams(id uuid primary key default gen_random_uuid(),name text,branch text,manager_staff_id uuid,supervisor_staff_id uuid,active boolean,is_sales_team boolean);
    create function public.current_app_role() returns public.app_role language sql stable as $$ select role from public.profiles where id=auth.uid() $$;
    create table storage.buckets(id text primary key,name text,public boolean);
    create table storage.objects(id uuid primary key,bucket_id text);
    alter table storage.objects enable row level security;
  `);
  for(const file of baseline) await db.query(await sql(file));
  for(const [role,uuid] of tokens){
    const appRole={admin:'admin',manager:'gerente',supervisor:'supervisor',other:'gerente'}[role];
    await db.query('insert into auth.users values($1)',[uuid]);
    await db.query('insert into staff_members values($1,$2,true)',[uuid,role]);
    await db.query('insert into profiles values($1,$2,$3,$1,$4)',[uuid,role,appRole,role==='admin']);
  }
  await db.query("insert into teams(name,branch,manager_staff_id,supervisor_staff_id,active,is_sales_team) values('Sintético','Local',$1,$2,true,true)",[manager,supervisor]);
  await db.query("insert into commercial_documents(id,original_filename,storage_path,mime_type,byte_size,confirmed_brand,effective_date,document_type,uploaded_by) values($1,'synthetic.pdf','test-only','application/pdf',1,'Peugeot','2026-11-01','price_list',$2)",[doc,admin]);
  for(const [vid,item,status,date,price] of [[v1,item1,'published_to_managers','2026-11-01',150],[v2,item2,'draft','2026-11-02',175]]){
    await db.query("insert into price_list_versions(id,brand,name,effective_date,version_number,status,created_by) values($1,'Peugeot','Synthetic',$2,1,$3,$4)",[vid,date,status,admin]);
    await db.query("insert into price_list_items(id,price_list_version_id,source_key,model,plan_type,total_installments,basic_value,pure_installment,cuota_1_value,upfront_stamp_value,base_surcharge) values($1,$2,'test','Synthetic','70/30',84,500,25,$3,4,10)",[item,vid,price]);
    await db.query('insert into price_list_sources(price_list_version_id,commercial_document_id) values($1,$2)',[vid,doc]);
    await db.query('insert into price_list_installment_segments(price_list_item_id,installment_from,installment_to,quota_value,stamp_value) values($1,2,84,22,2)',[item]);
  }
  await db.query("insert into price_list_structure_confirmations(id,price_list_version_id,manager_staff_id,status,confirmed_at,confirmed_by) values($1,$2,$3,'confirmed',now(),$3)",[confirmation,v1,manager]);
  await db.query('insert into price_list_item_surcharges(confirmation_id,price_list_item_id,surcharge_amount,updated_by) values($1,$2,17,$3)',[confirmation,item1,manager]);
  await db.query(await sql('20261128_052_secure_price_list_factory_values.sql'));
  await db.query(await sql('20261129_053_price_list_partial_updates.sql'));
  await db.query('commit');
  await new Promise(resolve => auth.listen(0, '127.0.0.1', resolve));
  worker = createTestHarness({ workers: [{ config: {
    name: 'nave-price-history-local',
    main: 'cloudflare/worker.ts',
    compatibility_date: '2026-10-30',
    compatibility_flags: ['nodejs_compat', 'nodejs_compat_populate_process_env'],
    hyperdrive: [{ binding: 'HYPERDRIVE', id: '00000000000000000000000000000000', localConnectionString: url.toString() }],
    vars: { SUPABASE_URL: 'http://127.0.0.1:' + auth.address().port, SUPABASE_ANON_KEY: 'synthetic' },
  } }] });
  await worker.listen();

  const historicalState = async () => (await db.query(
    'select c.*, s.surcharge_amount from price_list_structure_confirmations c join price_list_item_surcharges s on s.confirmation_id=c.id where c.id=$1',
    [confirmation],
  )).rows;
  const original = await historicalState();
  const adminData = await request('admin', 200);
  assert.deepEqual(adminData.items.map(item => Number(item.cuota_1_value)).sort(), [150, 175]);
  assert.ok(adminData.sources.some(source => source.commercial_document_id === doc));
  for (const role of ['manager', 'supervisor']) {
    const history = await request(role, 200);
    assertCommercialScope(history, [item1]);
    assertHistoricalPlan(history);
  }
  assertCommercialScope(await request('other', 200), []);
  await request('no-session', 401);
  await request('manager', 400, { action: 'save_surcharges', version_id: v1, surcharges: [{ item_id: item1, surcharge_amount: 99 }] });
  await request('manager', 400, { action: 'confirm', version_id: v1 });
  await request('admin', 400, { action: 'publish', version_id: v2 });
  await db.query('update price_list_items set subscription_normal_1=0,subscription_normal_3=40,subscription_ultra=50 where id=$1', [item2]);
  await request('admin', 200, { action: 'publish', version_id: v2 });
  await request('manager', 400, { action: 'save_subscriptions', version_id: v2, subscriptions: [{ item_id: item2, normal_1: null, normal_3: 40, ultra: 50 }] });

  function assertBothPlans(data) {
    assertCommercialScope(data, [item1, item2]);
    assertHistoricalPlan(data);
    const item = data.items.find(row => row.id === item2);
    assert.ok([item.normal_1, item.normal_3, item.ultra].every(value => value !== null));
    assert.deepEqual([item.normal_1, item.normal_3, item.ultra].map(Number), [0, 40, 50]);
  }
  assertBothPlans(await request('manager', 200));
  assertCommercialScope(await request('supervisor', 200), [item1]);
  await request('manager', 200, { action: 'confirm', version_id: v2 });
  assertBothPlans(await request('supervisor', 200));
  assertCommercialScope(await request('other', 200), []);
  assert.deepEqual(await historicalState(), original);
  assert.equal((await db.query('select count(*)::int as count from price_list_item_subscriptions where confirmation_id=$1', [confirmation])).rows[0].count, 0);
  console.log('Histórico confirmado y publicación nueva verificados por HTTP en workerd local.');
} finally {
  await worker?.close();
  if (auth.listening) await new Promise(resolve => auth.close(resolve));
  await db.end();
}
