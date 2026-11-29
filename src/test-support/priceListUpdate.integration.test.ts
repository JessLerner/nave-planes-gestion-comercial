import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from 'pg';
import { createPriceListUpdateDraft } from '../../api/price-list-update';

const url = process.env.NAVE_TEST_DATABASE_URL;
const enabled = Boolean(url && process.env.NAVE_TEST_DATABASE_ACKNOWLEDGE_ISOLATED === '1' && /(?:127\.0\.0\.1|localhost):54322/.test(url));
const uuid = () => crypto.randomUUID();

test('integración aislada: actualización parcial conserva planes, historial y rollback', { skip: enabled ? undefined : 'Requiere PostgreSQL local aislado en 127.0.0.1:54322.' }, async () => {
  const db = new Client({ connectionString: url }); await db.connect();
  const user = uuid(), version = uuid(), document = uuid(); const items = Array.from({ length: 8 }, () => uuid());
  try {
    await db.query('begin');
    await db.query(`insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at) values('00000000-0000-0000-0000-000000000000',$1,'authenticated','authenticated',$2,'x',now(),'{}','{}',now(),now())`, [user, `${user}@naveplan.local`]);
    await db.query(`insert into public.profiles(id,full_name,role,can_manage_price_lists) values($1,'Admin local','admin',true)`, [user]);
    await db.query(`insert into public.commercial_documents(id,original_filename,storage_path,mime_type,byte_size,confirmed_brand,effective_date,document_type,uploaded_by) values($1,'oficial.pdf',$2,'application/pdf',1,'Peugeot','2026-11-01','price_list',$3)`, [document, `test/${document}.pdf`, user]);
    await db.query(`insert into public.price_list_versions(id,brand,name,effective_date,version_number,status,created_by) values($1,'Peugeot','Base','2026-11-01',1,'published_to_managers',$2)`, [version, user]);
    await db.query(`insert into public.price_list_sources(price_list_version_id,commercial_document_id) values($1,$2)`, [version, document]);
    for (const [index, id] of items.entries()) {
      await db.query(`insert into public.price_list_items(id,price_list_version_id,source_key,model,plan_type,total_installments,basic_value,pure_installment,upfront_stamp_value,base_surcharge,delivery_terms,sort_order,subscription_normal_1,subscription_normal_3,subscription_ultra) values($1,$2,$3,$4,'70/30',84,100,10,0,1,null,$5,1,2,3)`, [id, version, `base-${index}`, `Modelo ${index}`, index]);
      await db.query(`insert into public.price_list_factory_values(price_list_item_id,cuota_1_value) values($1,11)`, [id]);
      await db.query(`insert into public.price_list_installment_segments(price_list_item_id,installment_from,installment_to,quota_value,sort_order) values($1,1,84,12,0)`, [id]);
    }
    const incoming = items.slice(0, 2).map((id, index) => ({ id: `changed-${index}`, document_id: document, data: { source_key: `new-${index}`, model: `Modelo ${index}`, plan_type: '70/30', total_installments: 84, basic_value: 200, pure_installment: 20, cuota_1_value: 22, upfront_stamp_value: 0, base_surcharge: 1, delivery_terms: null, segments: [{ installment_from: 1, installment_to: 84, quota_value: 24 }] } }));
    const created = await createPriceListUpdateDraft(db as any, { userId: user, baseVersionId: version, mode: 'partial', decisions: [...items.slice(0, 2).map((id, index) => ({ action: 'replace' as const, baseId: id, incomingId: `changed-${index}`, confirmed: true })), ...items.slice(2).map(baseId => ({ action: 'keep' as const, baseId }))], incoming });
    assert.equal((await db.query('select count(*)::int count from public.price_list_items where price_list_version_id=$1', [created.id])).rows[0].count, 8);
    assert.equal((await db.query(`select count(*)::int count from public.price_list_item_lineage where price_list_item_id in (select id from public.price_list_items where price_list_version_id=$1) and change_kind='changed'`, [created.id])).rows[0].count, 2);
    assert.equal((await db.query('select status from public.price_list_versions where id=$1', [version])).rows[0].status, 'published_to_managers');
    await assert.rejects(() => createPriceListUpdateDraft(db as any, { userId: user, baseVersionId: version, mode: 'partial', decisions: [], incoming: [] }), /posterior|vigente/);
    await db.query('rollback');
  } finally { await db.end(); }
});
