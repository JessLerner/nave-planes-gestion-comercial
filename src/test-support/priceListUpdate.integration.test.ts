import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from 'pg';
import { createPriceListUpdateDraft } from '../../api/price-list-update';
import { readFile } from 'node:fs/promises';

const url = process.env.NAVE_TEST_DATABASE_URL;
const enabled = Boolean(url && process.env.NAVE_TEST_DATABASE_ACKNOWLEDGE_ISOLATED === '1' && /(?:127\.0\.0\.1|localhost):54322/.test(url));
const uuid = () => crypto.randomUUID();

test('integración aislada: actualización parcial conserva planes, historial y rollback', { skip: enabled ? undefined : 'Requiere PostgreSQL local aislado en 127.0.0.1:54322.' }, async () => {
  const db = new Client({ connectionString: url }); await db.connect();
  const user = uuid(), version = uuid(), document = uuid(); const items = Array.from({ length: 8 }, () => uuid());
  try {
    await db.query('begin');
    await db.query(await readFile(new URL('../../supabase/migrations/20261129_053_price_list_partial_updates.sql', import.meta.url), 'utf8'));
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
    await db.query('savepoint fault');
    const bad = [{ ...incoming[0], data: { ...incoming[0].data, source_key: 'base-2' } }];
    await assert.rejects(() => createPriceListUpdateDraft(db as any, { userId: user, baseVersionId: version, mode: 'partial', decisions: [{ action: 'replace', baseId: items[0], incomingId: bad[0].id, confirmed: true }], incoming: bad }));
    await db.query('rollback to savepoint fault');
    assert.equal((await db.query('select count(*)::int n from public.price_list_versions where based_on_version_id=$1', [version])).rows[0].n, 0);
    const managers = [uuid(), uuid()];
    for (const [index, manager] of managers.entries()) {
      await db.query(`insert into public.staff_members(id,full_name,active) values($1,$2,true)`, [manager, `Gerente prueba ${manager}`]);
      await db.query(`insert into public.teams(name,branch,manager_staff_id,active,is_sales_team) values($1,'Prueba',$2,true,true)`, [`Equipo prueba ${manager}`, manager]);
      const confirmation = await db.query(`insert into public.price_list_structure_confirmations(price_list_version_id,manager_staff_id,status,confirmed_at,confirmed_by) values($1,$2,'confirmed',now(),$3) returning id`, [version,manager,user]);
      for (const id of items) await db.query(`insert into public.price_list_item_subscriptions(confirmation_id,price_list_item_id,normal_1,normal_3,ultra,updated_by) values($1,$2,$3,$4,$5,$6)`, [confirmation.rows[0].id,id,10+index,20+index,30+index,user]);
    }
    const created = await createPriceListUpdateDraft(db as any, { userId: user, baseVersionId: version, mode: 'partial', decisions: [...items.slice(0, 2).map((id, index) => ({ action: 'replace' as const, baseId: id, incomingId: `changed-${index}`, confirmed: true })), ...items.slice(2).map(baseId => ({ action: 'keep' as const, baseId }))], incoming });
    assert.equal((await db.query('select count(*)::int count from public.price_list_items where price_list_version_id=$1', [created.id])).rows[0].count, 8);
    assert.equal((await db.query(`select count(*)::int count from public.price_list_items i join public.price_list_item_lineage l on l.price_list_item_id=i.id where i.price_list_version_id=$1 and l.change_kind='kept' and i.subscription_normal_1=1 and i.subscription_normal_3=2 and i.subscription_ultra=3`, [created.id])).rows[0].count, 6);
    assert.equal((await db.query(`select has_table_privilege('authenticated','public.price_list_factory_values','select') as allowed`)).rows[0].allowed, false);
    assert.equal((await db.query(`select has_table_privilege('authenticated','public.commercial_documents','select') as allowed`)).rows[0].allowed, false);
    assert.equal((await db.query(`select count(*)::int count from public.price_list_item_lineage where price_list_item_id in (select id from public.price_list_items where price_list_version_id=$1) and change_kind='changed'`, [created.id])).rows[0].count, 2);
    assert.equal((await db.query('select status from public.price_list_versions where id=$1', [version])).rows[0].status, 'published_to_managers');
    await db.query(`update public.price_list_items set subscription_normal_1=1,subscription_normal_3=2,subscription_ultra=3 where price_list_version_id=$1 and subscription_normal_1 is null`, [created.id]);
    await db.query(`select set_config('request.jwt.claim.sub',$1,true)`, [user]);
    const changedItem = (await db.query<{ id: string }>(
      'select id from public.price_list_items where price_list_version_id=$1 and source_key=$2',
      [created.id, 'new-0'],
    )).rows[0].id;
    const publicationState = async () => (await db.query(
      `select v.id,v.status,v.published_for_managers_at,
              (select count(*)::int from public.price_list_structure_confirmations c where c.price_list_version_id=v.id) as confirmations
         from public.price_list_versions v where v.id=any($1::uuid[]) order by v.id`,
      [[version, created.id]],
    )).rows;
    const beforePublication = await publicationState();
    for (const incompleteRange of [null, { end: 83, amount: 24 }, { end: 84, amount: 0 }]) {
      await db.query('savepoint incomplete_tramos');
      await db.query('delete from public.price_list_installment_segments where price_list_item_id=$1', [changedItem]);
      if (incompleteRange) {
        await db.query(
          'insert into public.price_list_installment_segments(price_list_item_id,installment_from,installment_to,quota_value) values($1,1,$2,$3)',
          [changedItem, incompleteRange.end, incompleteRange.amount],
        );
      }
      await db.query('savepoint rejected_publication');
      await assert.rejects(
        () => db.query('select public.publish_price_list_to_managers($1)', [created.id]),
        /faltan tramos revisados o importes mayores a cero para Modelo 0/,
      );
      await db.query('rollback to savepoint rejected_publication');
      assert.deepEqual(await publicationState(), beforePublication);
      await db.query('rollback to savepoint incomplete_tramos');
      await db.query('release savepoint incomplete_tramos');
    }
    await db.query('select public.publish_price_list_to_managers($1)', [created.id]);
    const published = await publicationState();
    assert.equal(published.find(row => row.id === created.id)?.status, 'published_to_managers');
    assert.deepEqual(published.find(row => row.id === version), beforePublication.find(row => row.id === version));
    const approvals = await db.query(`select c.manager_staff_id,s.status,count(*)::int n from public.price_list_item_confirmation_status s join public.price_list_structure_confirmations c on c.id=s.confirmation_id where c.price_list_version_id=$1 group by c.manager_staff_id,s.status`, [created.id]);
    for (const manager of managers) { assert.equal(approvals.rows.find(row => row.manager_staff_id===manager && row.status==='confirmed')?.n, 6); assert.equal(approvals.rows.find(row => row.manager_staff_id===manager && row.status==='pending')?.n, 2); }
    const values = await db.query(`select c.manager_staff_id,s.normal_1 from public.price_list_item_subscriptions s join public.price_list_structure_confirmations c on c.id=s.confirmation_id join public.price_list_item_lineage l on l.price_list_item_id=s.price_list_item_id where c.price_list_version_id=$1 and l.base_price_list_item_id=$2 order by c.manager_staff_id`, [created.id, items[2]]);
    assert.equal(Number(values.rows.find(row => row.manager_staff_id===managers[0]).normal_1),10);
    assert.equal(Number(values.rows.find(row => row.manager_staff_id===managers[1]).normal_1),11);
    await db.query(`update public.price_list_item_subscriptions set normal_1=99 where confirmation_id=(select id from public.price_list_structure_confirmations where price_list_version_id=$1 and manager_staff_id=$2)`, [created.id, managers[0]]);
    assert.equal(Number((await db.query(`select s.normal_1 from public.price_list_item_subscriptions s join public.price_list_structure_confirmations c on c.id=s.confirmation_id join public.price_list_item_lineage l on l.price_list_item_id=s.price_list_item_id where c.price_list_version_id=$1 and c.manager_staff_id=$2 and l.base_price_list_item_id=$3`, [created.id,managers[1],items[2]])).rows[0].normal_1),11);
    const managerUser = uuid();
    await db.query(`insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at) values('00000000-0000-0000-0000-000000000000',$1,'authenticated','authenticated',$2,'x',now(),'{}','{}',now(),now())`, [managerUser,`${managerUser}@naveplan.local`]);
    await db.query(`insert into public.profiles(id,full_name,role,staff_member_id) values($1,'Gerente local','gerente',$2)`, [managerUser, managers[0]]);
    await db.query(`select set_config('request.jwt.claim.sub',$1,true)`, [managerUser]);
    await db.query('select public.confirm_price_list_for_my_structure($1)', [created.id]);
    const scopes = await db.query(`select manager_staff_id,status from public.price_list_structure_confirmations where price_list_version_id=$1 and manager_staff_id=any($2::uuid[])`, [created.id,managers]);
    assert.equal(scopes.rows.find(row=>row.manager_staff_id===managers[0]).status,'confirmed');
    assert.equal(scopes.rows.find(row=>row.manager_staff_id===managers[1]).status,'pending');
    await assert.rejects(() => createPriceListUpdateDraft(db as any, { userId: user, baseVersionId: version, mode: 'partial', decisions: [], incoming: [] }), /posterior|vigente/);
    await db.query('rollback');
  } finally { await db.end(); }
});
