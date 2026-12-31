import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { listSales, detailSale, listConfirmed, managementConfirmedSales } from '../../api/presentation-sales';
import { SaleOptions } from '../components/operations/PresentationSaleSelector';

test('ID Ventas: procedencia, unicidad y alcance vigente para lista y detalle', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`attach ':memory:' as public;
      attach ':memory:' as presentation_private;
      create table public.profiles(id text, role text, team_id text, staff_member_id text);
      create table public.teams(id text, active int, is_sales_team int, supervisor_staff_id text);
      create table public.sellers(id text, team_id text, active int, staff_member_id text);
      create table public.staff_members(id text, active int, full_name text);
      create table public.presentation_drafts(operation_id text, seller_staff_member_id text, sales_method text, sales_minute_revision int,
        sales_details text, contract_front_pdf blob, document_version integer, prior_subscription text);
      create table public.parte_diario_submissions(operation_id text, confirmed_at text, sale_id text, seller_id text,
        seller_staff_id text, payload text);
      create table public.cantada_erasures(operation_id text);
      create table presentation_private.effective_confirmations(operation_id text, confirmed_at text);
      create table public.source_sync_runs(id text, source_key text, source_sheet text, imported_by text, run_status text);
      create table public.source_sync_errors(run_id text, source_key text, created_at text, error_code text);
      create table public.sales_operations(id text primary key, external_id text unique, operation_date text, brand text, client_name text,
        model text, subscription_number text, seller_id text, team_id text, source_updated_at text, source_sync_run_id text, cantada_source text);
      insert into public.profiles values ('one','supervisor','a','s1'),('two','supervisor','b','s2');
      insert into public.teams values ('a',1,1,'s1'),('b',1,1,'s2');
      insert into public.sellers values ('seller','a',1,'staff'); insert into public.staff_members values ('staff',1,'Ana Sintética & Equipo'),('otro',1,'Otro Legajo');
      insert into public.source_sync_runs values ('run','app_control_operaciones:id_ventas','ID Ventas','sync-app-control-sales','completed');`);
    const insert = db.prepare("insert into public.sales_operations values (?,?, '2026-01-01','Marca','Cliente',null,null,?,?, '2026-01-01',?, null)");
    const prefix = 'app_control_operaciones:id_ventas:';
    insert.run('valid', prefix+'v1','seller','a','run');
    insert.run('manual', null,'seller','a',null);
    insert.run('unverified', prefix+'v2','seller','a',null);
    insert.run('unresolved', prefix+'v3',null,'a','run');
    insert.run('no-team', prefix+'v4','seller',null,'run');
    assert.throws(() => insert.run('duplicate',prefix+'v1','seller','a','run'), /unique/i);
    const list = (actor: string) => db.prepare(listSales.replaceAll('::text','')).all({ $1: actor }).map(row => row.id);
    const detail = (actor: string) => db.prepare(detailSale.replaceAll('::text','')).get({ $1: actor, $2: 'valid' });
    assert.deepEqual(list('one'), ['no-team','valid']);
    assert.deepEqual(list('two'), []);
    assert.equal(detail('two'), undefined);
    assert.equal(detail('one')?.id, 'valid');
    assert.equal(detail('one')?.draft_status, 'available');
    assert.equal(detail('one')?.cash_seller_name, null);
    db.exec("insert into public.presentation_drafts (operation_id, seller_staff_member_id, sales_method, sales_minute_revision) values ('valid','staff','hogar',1)");
    assert.equal(detail('one')?.draft_status, 'linked');
    assert.equal(detail('one')?.sales_method, 'hogar');
    assert.equal(detail('one')?.cash_seller_name, 'Ana Sintética & Equipo');
    assert.equal(detail('two'), undefined);
    assert.equal(detail('anonymous'), undefined);
    db.exec("update public.staff_members set full_name=' ' where id='staff'");
    assert.equal(detail('one')?.cash_seller_name, null);
    db.exec("update public.staff_members set full_name='Ana Sintética & Equipo' where id='staff'");
    db.exec("update public.presentation_drafts set seller_staff_member_id='otro'");
    assert.equal(detail('one')?.draft_status, 'conflict');
    assert.equal(detail('one')?.cash_seller_name, null);
    db.exec("update public.presentation_drafts set seller_staff_member_id='staff'");
    db.exec("update public.staff_members set active=0");
    assert.equal(detail('one')?.draft_status, 'unavailable');
    assert.equal(detail('one')?.cash_seller_name, null);
    db.exec("update public.staff_members set active=1");
    db.exec("update public.sellers set team_id='b'");
    assert.equal(detail('one'), undefined);
    assert.deepEqual(list('two'), ['no-team','valid']);
    db.exec("update public.teams set supervisor_staff_id='replacement' where id='b'");
    assert.equal(detail('two'), undefined);
    db.exec("update public.teams set supervisor_staff_id='s2' where id='b'");
    db.exec("insert into public.source_sync_runs values ('later','app_control_operaciones:id_ventas','ID Ventas','sync-app-control-sales','completed_with_errors')");
    db.prepare("insert into public.source_sync_errors values ('later',?,'2026-01-02',null)").run(prefix+'v1');
    assert.deepEqual(list('two'), ['no-team']);
  } finally { db.close(); }
});

test('la lista vacía comunica el estado sin ofrecer selección', () => {
  const html = renderToStaticMarkup(createElement(SaleOptions, { rows: [], search: '', select() {} }));
  assert.match(html, /No hay borradores en tu equipo/);
  assert.doesNotMatch(html, /<button/);
});


// The period boundary uses PostgreSQL timestamps and time zones. Run on disposable PGlite when installed.
const requireFixture = createRequire(import.meta.url);
let hasPostgresFixture = false;
try { hasPostgresFixture = Boolean(requireFixture.resolve('@electric-sql/pglite')); } catch { /* Optional test dependency. */ }

test('Presentadas filtra por confirmación en Argentina y conserva el equipo registrado', {
  skip: !hasPostgresFixture && 'Requiere @electric-sql/pglite en NODE_PATH.',
}, async () => {
  const { PGlite } = requireFixture('@electric-sql/pglite');
  const db = new PGlite();
  const december = '00000000-0000-4000-8000-000000000012';
  const january = '00000000-0000-4000-8000-000000000001';
  try {
    await db.exec(`
      create schema presentation_private;
      create table public.monthly_config(id uuid primary key, start_date date, end_date date, commercial_closed_at timestamptz);
      create table public.profiles(id text, role text, team_id text, staff_member_id text);
      create table public.teams(id text, is_sales_team boolean, supervisor_staff_id text, manager_staff_id text);
      create table public.sellers(id text, team_id text, active boolean, staff_member_id text);
      create table public.staff_members(id text, active boolean, full_name text);
      create table public.presentation_drafts(operation_id text, seller_staff_member_id text, document_version integer,
        sales_minute_revision int, sales_details jsonb);
      create table public.sales_operations(id text primary key, operation_date date, brand text, client_name text,
        model text, subscription_number text, seller_id text, team_id text);
      create table presentation_private.effective_confirmations(operation_id text, confirmed_by text, confirmed_at timestamptz);
      create table presentation_private.dossier_versions(operation_id text, confirmed_by text, confirmed_at timestamptz,
        document_version integer, draft jsonb);
      insert into public.monthly_config values
        ('${december}','2026-12-01','2026-12-31','2026-12-31 23:59-03'),
        ('${january}','2027-01-02','2027-01-29',null);
      insert into public.profiles values ('s-a','supervisor','team-a','sup-a'),('s-b','supervisor','team-b','sup-b'),
        ('g-a','gerente',null,'manager-a'),('global','admin',null,null);
      insert into public.teams values ('team-a',true,'sup-a','manager-a'),('team-b',true,'sup-b','manager-b');
      insert into public.staff_members values ('seller-staff',true,'Vendedor sintético');
      insert into public.sellers values ('seller','team-b',true,'seller-staff');
      insert into public.sales_operations
        select id,'2026-12-12','Marca','Cliente sintético',null,null,'seller',team
        from (values ('old','team-a'),('gap','team-a'),('next','team-a'),('last','team-a'),
          ('after','team-a'),('other','team-b')) rounds(id, team);
      insert into public.presentation_drafts
        select id,'seller-staff',0,0,'{}' from public.sales_operations;
      insert into presentation_private.effective_confirmations values
        ('old','s-a','2027-01-01T02:59:59Z'),
        ('gap','s-a','2027-01-02T02:59:59Z'),
        ('next','s-a','2027-01-02T03:00:00Z'),
        ('last','s-a','2027-01-30T02:59:59Z'),
        ('after','s-a','2027-01-30T03:00:00Z'),
        ('other','s-b','2027-01-02T03:00:00Z');
    `);
    const ids = async (sql: string, params: string[]) =>
      (await db.query(sql, params)).rows.map((row: { id: string }) => row.id);
    assert.deepEqual(await ids(listConfirmed, ['s-a', december]), ['old']);
    assert.deepEqual(await ids(listConfirmed, ['s-a', january]), ['last', 'next']);
    assert.deepEqual(await ids(listConfirmed, ['s-b', january]), ['other']);
    assert.deepEqual(await ids(managementConfirmedSales, ['g-a', '', '0', january]), ['last', 'next']);
    assert.deepEqual(await ids(managementConfirmedSales, ['global', '', '0', january]), ['last', 'next', 'other']);
  } finally { await db.close(); }
});
