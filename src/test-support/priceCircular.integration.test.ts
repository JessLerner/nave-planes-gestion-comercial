import assert from 'node:assert/strict';
import test from 'node:test';
import { Pool } from 'pg';
import { importPriceCircular } from '../../api/price-circular';

const url = process.env.NAVE_TEST_DATABASE_URL;
const enabled = Boolean(url && process.env.NAVE_TEST_DATABASE_ACKNOWLEDGE_ISOLATED === '1'
  && ['127.0.0.1', 'localhost'].includes(new URL(url).hostname) && new URL(url).port === '54322');

test('integración aislada: circular parcial, duplicada y fuera de orden conserva fuentes y versiones', {
  skip: enabled ? undefined : 'Requiere Supabase local aislado en 127.0.0.1:54322.',
}, async () => {
  const pool = new Pool({ connectionString: url });
  const db = await pool.connect();
  const admin = crypto.randomUUID();
  const brand = 'Fixture ' + admin;
  const importItems = (issuedOn: string, file: string, items: unknown[]) => importPriceCircular(db, admin, brand, {
    issued_on: issuedOn, effective_date: '2026-11-30', base_surcharge: 1, items,
    document: { filename: file + '.pdf', path: 'price-lists/' + admin + '/' + file, mime_type: 'application/pdf', byte_size: 1 },
  });
  const model = { model: 'Modelo compartido', planType: '80/20', totalInstallments: 4, basicValue: 100, pureInstallment: 10, cuota1Value: 19,
    segments: [{ from: 2, to: 4, quotaValue: 20, stampValue: 2 }] };
  try {
    await db.query('begin');
    await db.query(`insert into auth.users(id,email) values($1,$2)`, [admin, admin + '@naveplan.local']);
    await db.query(`insert into public.profiles(id,full_name,role,can_manage_price_lists) values($1,'Admin prueba','admin',true)
      on conflict(id) do update set role='admin',can_manage_price_lists=true`, [admin]);
    for (const file of ['base', 'new', 'late', 'conflict']) {
      await db.query(`insert into storage.objects(bucket_id,name,owner_id) values('commercial-documents',$1,$2)`, ['price-lists/' + admin + '/' + file, admin]);
    }
    const base = await importItems('2026-11-01', 'base', [{ planIdentity: 'A', fields: model }, { planIdentity: 'B', fields: model }]);
    await db.query(`update public.price_list_versions set status='published_to_managers',published_for_managers_at=now() where id=$1`, [base]);
    assert.equal(await importItems('2026-11-01', 'base', [{ planIdentity: 'A', fields: model }, { planIdentity: 'B', fields: model }]), base);
    const draft = await importItems('2026-11-20', 'new', [{ planIdentity: 'A', fields: {
      model: 'Modelo actualizado', segments: [{ from: 2, to: 2, quotaValue: 28.5, stampValue: 2 }],
    } }]);
    assert.notEqual(draft, base);
    assert.equal(await importItems('2026-11-12', 'late', [{ planIdentity: 'A', fields: { model: 'Modelo intermedio', basicValue: 150 } }]), draft);
    assert.equal(await importItems('2026-11-12', 'late', [{ planIdentity: 'A', fields: { model: 'Modelo intermedio', basicValue: 150 } }]), draft);
    await db.query('savepoint conflicting_circular');
    await assert.rejects(() => importItems('2026-11-20', 'conflict', [{ planIdentity: 'A', fields: { model: 'Contradicción' } }]), /conflicto a igual fecha/);
    await db.query('rollback to savepoint conflicting_circular');
    const plans = await db.query(`select model,basic_value::float8 value,source_details,price_list_version_id
      from public.price_list_items where price_list_version_id in ($1,$2) order by source_key`, [base, draft]);
    const current = plans.rows.filter(row => row.price_list_version_id === draft);
    assert.deepEqual(current.map(row => [row.model, row.value]), [['Modelo actualizado', 150], ['Modelo compartido', 100]]);
    assert.deepEqual(current[0].source_details.circularHistory.model.map((entry: { issuedOn: string }) => entry.issuedOn), ['2026-11-01', '2026-11-12', '2026-11-20']);
    assert.ok(plans.rows.filter(row => row.price_list_version_id === base).every(row => row.model === 'Modelo compartido'));
    const segments = await db.query(`select s.installment_from,s.installment_to,s.stamp_value::float8 stamp,s.total_value::float8 total
      from public.price_list_installment_segments s join public.price_list_items i on i.id=s.price_list_item_id
      where i.price_list_version_id=$1 and i.source_key='circular:A' order by s.installment_from`, [draft]);
    assert.deepEqual(segments.rows, [
      { installment_from: 2, installment_to: 2, stamp: 2, total: 30.5 },
      { installment_from: 3, installment_to: 4, stamp: 2, total: 22 },
    ]);
    const sources = await db.query('select count(*)::int n from public.price_list_sources where price_list_version_id=$1', [draft]);
    assert.equal(sources.rows[0].n, 3);
  } finally {
    await db.query('rollback');
    db.release();
    await pool.end();
  }
});
