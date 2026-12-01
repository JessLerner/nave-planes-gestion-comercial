import { importPriceCircular, lockPriceCircularBrand } from './price-circular';
import { databasePool } from './lib/database';
import { createPriceListUpdateDraft } from './price-list-update';

type Request = { method?: string; headers?: Record<string, string | string[] | undefined>; body?: unknown };
type Response = { status: (code: number) => Response; json: (body: unknown) => Response };
type Profile = { id: string; role: 'direccion' | 'admin' | 'gerente' | 'supervisor' | 'rrhh'; staff_member_id: string | null; can_manage_price_lists: boolean };

const connectionString = process.env.POSTGRES_URL || process.env.DATABASE_URL || '';
const pool = databasePool(connectionString);

async function authenticatedUserId(request: Request) {
  const authorizationHeader = request.headers?.authorization;
  const authorization = Array.isArray(authorizationHeader) ? authorizationHeader[0] : authorizationHeader;
  if (!authorization?.startsWith('Bearer ') || !process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) return null;
  const result = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, {
    headers: { Authorization: authorization, apikey: process.env.SUPABASE_ANON_KEY },
  });
  return result.ok ? ((await result.json() as { id?: string }).id || null) : null;
}

const isUuid = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value);
const numberValue = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
const PRICE_LIST_BRANDS = new Set(['Renault', 'Peugeot', 'Citroën', 'Fiat', 'Jeep/RAM', 'MG', 'Leapmotor']);

export default async function handler(request: Request, response: Response) {
  if (!connectionString) return response.status(503).json({ success: false, message: 'La base operativa no está configurada.' });
  const userId = await authenticatedUserId(request);
  if (!userId) return response.status(401).json({ success: false, message: 'Sesión no válida o vencida.' });

  const db = await pool.connect();
  try {
    const profileResult = await db.query<Profile>(
      "select id,role,staff_member_id,(role='direccion' or can_manage_price_lists) as can_manage_price_lists from public.profiles where id=$1 limit 1",
      [userId],
    );
    const profile = profileResult.rows[0];
    if (!profile) return response.status(403).json({ success: false, message: 'Tu cuenta no tiene perfil operativo asignado.' });

    if (request.method === 'GET') {
      if (profile.can_manage_price_lists) {
        const [versions, items, segments, sources] = await Promise.all([
          db.query(`select id,brand,name,effective_date,version_number,status,source_currency,display_currency,exchange_rate,exchange_rate_source,exchange_rate_overridden,published_for_managers_at from public.price_list_versions order by effective_date desc,brand,version_number desc`),
          db.query(`select item.id,item.price_list_version_id,item.source_key,item.source_details->>'circularIdentity' as circular_identity,item.model,item.plan_type,item.total_installments,item.basic_value,item.pure_installment,factory.cuota_1_value,item.upfront_stamp_value,item.base_surcharge,item.subscription_normal_1,item.subscription_normal_3,item.subscription_ultra,item.delivery_terms,item.sort_order from public.price_list_items item join public.price_list_factory_values factory on factory.price_list_item_id=item.id order by item.sort_order,item.model`),
          db.query(`select id,price_list_item_id,installment_from,installment_to,quota_value,stamp_value,total_value,source_label,sort_order from public.price_list_installment_segments order by installment_from`),
          db.query(`select source.price_list_version_id,document.id as commercial_document_id,document.original_filename,document.document_type,document.effective_date,document.metadata->>'issued_on' as issued_on from public.price_list_sources source join public.commercial_documents document on document.id=source.commercial_document_id order by source.source_order`),
        ]);
        return response.status(200).json({ success: true, scope: 'manage', versions: versions.rows, items: items.rows, segments: segments.rows, sources: sources.rows });
      }

      if (!profile.staff_member_id) return response.status(403).json({ success: false, message: 'Tu perfil no está vinculado a una estructura comercial.' });
      const managerScope = profile.role === 'gerente';
      const confirmations = await db.query(managerScope ? `
        select confirmation.id,confirmation.price_list_version_id,confirmation.status,confirmation.confirmed_at,
               version.brand,version.name,version.effective_date
          from public.price_list_structure_confirmations confirmation
          join public.price_list_versions version on version.id=confirmation.price_list_version_id
         where confirmation.manager_staff_id=$1 and version.status='published_to_managers'
         order by version.effective_date desc,version.brand
      ` : `
        select confirmation.id,confirmation.price_list_version_id,confirmation.status,confirmation.confirmed_at,
               version.brand,version.name,version.effective_date
          from public.price_list_structure_confirmations confirmation
          join public.price_list_versions version on version.id=confirmation.price_list_version_id
          join public.teams team on team.manager_staff_id=confirmation.manager_staff_id
         where team.supervisor_staff_id=$1 and team.active and team.is_sales_team
           and confirmation.status='confirmed' and version.status='published_to_managers'
         order by version.effective_date desc,version.brand
      `, [profile.staff_member_id]);
      const confirmationIds = confirmations.rows.map(row => row.id);
      if (!confirmationIds.length) return response.status(200).json({ success: true, scope: managerScope ? 'manager' : 'supervisor', confirmations: [], items: [], segments: [] });

      // Legacy confirmed plans have a surcharge row, but no contemporary
      // subscription rows. Keep the old plan visible without exposing amounts
      // from which the factory installment could be inferred.
      const items = await db.query(`
        select item.id,item.price_list_version_id,item.model,item.plan_type,item.total_installments,item.basic_value,item.pure_installment,item.upfront_stamp_value,item.delivery_terms,
               subscription.normal_1,subscription.normal_3,subscription.ultra
          from public.price_list_structure_confirmations confirmation
          join public.price_list_items item on item.price_list_version_id=confirmation.price_list_version_id
          left join public.price_list_item_subscriptions subscription
            on subscription.confirmation_id=confirmation.id and subscription.price_list_item_id=item.id
         where confirmation.id=any($1::uuid[])
           and (subscription.id is not null or (
             confirmation.status='confirmed'
             and not exists (
               select 1 from public.price_list_item_subscriptions recorded
               where recorded.confirmation_id=confirmation.id
             )
             and exists (
               select 1 from public.price_list_item_surcharges historical
               where historical.confirmation_id=confirmation.id and historical.price_list_item_id=item.id
             )
           ))
         order by item.sort_order,item.model
      `, [confirmationIds]);
      const itemIds = items.rows.map(row => row.id);
      const segments = itemIds.length ? await db.query(
        `select price_list_item_id,installment_from,installment_to,total_value,source_label,sort_order from public.price_list_installment_segments where price_list_item_id=any($1::uuid[]) order by installment_from`,
        [itemIds],
      ) : { rows: [] };
      return response.status(200).json({ success: true, scope: managerScope ? 'manager' : 'supervisor', confirmations: confirmations.rows, items: items.rows, segments: segments.rows });
    }

    if (request.method !== 'POST') return response.status(405).json({ success: false, message: 'Método no permitido.' });
    const body = request.body as { action?: unknown; version_id?: unknown; base_version_id?: unknown; surcharges?: unknown };
    const action = typeof body?.action === 'string' ? body.action : '';
    const versionId = action === 'create_update_draft' ? body?.base_version_id : body?.version_id;
    if (!['create_renault_draft', 'create_assisted_draft', 'get_bna_rate', 'create_mg_draft', 'import_price_circular'].includes(action) && !isUuid(versionId)) return response.status(400).json({ success: false, message: 'Lista inválida.' });

    await db.query('begin');
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userId]);
    if (action === 'get_bna_rate') {
      const bna = await fetch('https://www.bna.com.ar/Personas');
      const page = await bna.text();
      const match = page.match(/Dolar U\.S\.A[\s\S]{0,300}?<td[^>]*>\s*([\d.,]+)\s*<\/td>/i);
      const sale = page.match(/Dolar U\.S\.A[\s\S]{0,500}?Venta[\s\S]{0,500}?([\d.,]+)/i);
      const value = Number((sale?.[1] || match?.[1] || '').replace(/\./g, '').replace(',', '.'));
      if (!bna.ok || !Number.isFinite(value) || value <= 0) throw new Error('No se pudo obtener el dólar vendedor de Banco Nación. Ingresalo manualmente.');
      await db.query('commit');
      return response.status(200).json({ success: true, exchange_rate: value, exchange_rate_source: 'Banco Nación · dólar billete vendedor' });
    }
    if (action === 'import_price_circular') {
      if (!profile.can_manage_price_lists) throw new Error('No tenés permiso para importar circulares.');
      const circular = body as Parameters<typeof importPriceCircular>[3] & { brand?: unknown };
      if (typeof circular.brand !== 'string' || !PRICE_LIST_BRANDS.has(circular.brand)) throw new Error('Seleccioná una marca válida.');
      const id = await importPriceCircular(db, userId, circular.brand, circular);
      const saved = await db.query<{ status: string }>('select status from public.price_list_versions where id=$1', [id]);
      await db.query('commit');
      return response.status(200).json({ success: true, version_id: id, existing_published: saved.rows[0]?.status === 'published_to_managers' });
    }
    if (action === 'create_update_draft') {
      if (!profile.can_manage_price_lists) throw new Error('No tenés permiso para guardar una actualización de lista.');
      const result = await createPriceListUpdateDraft(db, {
        userId,
        baseVersionId: body.base_version_id,
        mode: (body as { mode?: unknown }).mode,
        confirmFullReplacement: (body as { confirm_full_replacement?: unknown }).confirm_full_replacement,
        decisions: (body as { decisions?: unknown }).decisions,
        incoming: (body as { incoming?: unknown }).incoming,
      });
      await db.query('commit');
      return response.status(200).json({ success: true, version_id: result.id });
    }
    if (action === 'create_renault_draft' || action === 'create_mg_draft' || action === 'create_assisted_draft') {
      if (!profile.can_manage_price_lists) throw new Error('No tenés permiso para crear borradores.');
      const draft = body as { name?: unknown; brand?: unknown; effective_date?: unknown; base_surcharge?: unknown; exchange_rate?: unknown; exchange_rate_source?: unknown; document?: { filename?: unknown; path?: unknown; mime_type?: unknown; byte_size?: unknown }; documents?: Array<{ filename?: unknown; path?: unknown; mime_type?: unknown; byte_size?: unknown }>; items?: Array<{ sourceKey?: string; model?: string; planType?: string; totalInstallments?: number; basicValue?: number; pureInstallment?: number; cuota1Value?: number; upfrontStampValue?: number; deliveryTerms?: string | null; segments?: Array<{ from?: number; to?: number; quotaValue?: number }> }> };
      const base = numberValue(draft.base_surcharge);
      if (!draft.document || !Array.isArray(draft.items) || !draft.items.length || !base || base <= 0 || typeof draft.effective_date !== 'string') throw new Error('Completá vigencia, sobrepauta base y datos del archivo.');
      const document = draft.document;
      if (typeof document.filename !== 'string' || typeof document.path !== 'string' || typeof document.mime_type !== 'string' || !numberValue(document.byte_size)) throw new Error('El archivo no se subió correctamente.');
      const brand = action === 'create_mg_draft' ? 'MG' : action === 'create_renault_draft' ? 'Renault' : draft.brand;
      if (typeof brand !== 'string' || !PRICE_LIST_BRANDS.has(brand)) throw new Error('Seleccioná una marca válida para la circular.');
      const rate = action === 'create_mg_draft' ? numberValue(draft.exchange_rate) : null;
      if (action === 'create_mg_draft' && (!rate || rate <= 0)) throw new Error('Ingresá una cotización válida de dólar vendedor.');
      const version = await db.query<{ id: string }>(`insert into public.price_list_versions(brand,name,effective_date,source_currency,exchange_rate,exchange_rate_source,exchange_rate_overridden,created_by) values($1,$2,$3,$4,$5,$6,$7,$8) returning id`, [brand, typeof draft.name === 'string' ? draft.name : `Lista ${brand} ${draft.effective_date}`, draft.effective_date, rate ? 'USD' : 'ARS', rate, rate ? (typeof draft.exchange_rate_source === 'string' ? draft.exchange_rate_source : 'Manual') : null, rate ? !String(draft.exchange_rate_source || '').includes('Banco Nación') : false, userId]);
      for (const source of draft.documents || [document]) { if (typeof source.filename !== 'string' || typeof source.path !== 'string' || typeof source.mime_type !== 'string' || !numberValue(source.byte_size)) throw new Error('Uno de los archivos no se subió correctamente.'); const storedDocument = await db.query<{ id: string }>(`insert into public.commercial_documents(original_filename,storage_path,mime_type,byte_size,confirmed_brand,effective_date,document_type,uploaded_by) values($1,$2,$3,$4,$5,$6,'price_list',$7) returning id`, [source.filename, source.path, source.mime_type, source.byte_size, brand, draft.effective_date, userId]); await db.query(`insert into public.price_list_sources(price_list_version_id,commercial_document_id) values($1,$2)`, [version.rows[0].id, storedDocument.rows[0].id]); }
      for (const [sortOrder, item] of draft.items.entries()) {
        if (!item.sourceKey || !item.model || !item.planType || !numberValue(item.totalInstallments) || !numberValue(item.basicValue) || !numberValue(item.pureInstallment) || !numberValue(item.cuota1Value) || !item.segments?.length) throw new Error('El Excel contiene un plan incompleto.');
        const multiplier = rate || 1; const basicValue = Number(item.basicValue) * multiplier; const pureValue = Number(item.pureInstallment) * multiplier; const cuota1Value = Number(item.cuota1Value) * multiplier;
        const upfrontStamp = numberValue(item.upfrontStampValue) || 0;
        if (upfrontStamp === null || upfrontStamp < 0) throw new Error('El Excel contiene un sellado Renault inválido.');
        const saved = await db.query<{ id: string }>(`insert into public.price_list_items(price_list_version_id,source_key,model,plan_type,total_installments,basic_value,pure_installment,upfront_stamp_value,base_surcharge,delivery_terms,sort_order) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`, [version.rows[0].id, item.sourceKey, item.model, item.planType, item.totalInstallments, basicValue, pureValue, upfrontStamp * multiplier, base, typeof item.deliveryTerms === 'string' ? item.deliveryTerms || null : null, sortOrder]);
        await db.query(`insert into public.price_list_factory_values(price_list_item_id,cuota_1_value) values($1,$2)`, [saved.rows[0].id, cuota1Value]);
        for (const [segmentOrder, segment] of item.segments.entries()) {
          if (!numberValue(segment.from) || !numberValue(segment.to) || numberValue(segment.quotaValue) === null) throw new Error('El Excel contiene un tramo inválido.');
          await db.query(`insert into public.price_list_installment_segments(price_list_item_id,installment_from,installment_to,quota_value,sort_order) values($1,$2,$3,$4,$5)`, [saved.rows[0].id, segment.from, segment.to, Number(segment.quotaValue) * multiplier, segmentOrder]);
        }
      }
    } else if (action === 'archive') {
      if (!profile.can_manage_price_lists) throw new Error('No tenés permiso para retirar listas de precios.');
      const archived = await db.query(`update public.price_list_versions set status='archived',archived_at=now() where id=$1 and status <> 'archived' returning id`, [versionId]);
      if (!archived.rowCount) throw new Error('La lista ya fue retirada o no existe.');
    } else if (action === 'save_official_values') {
      if (!profile.can_manage_price_lists) throw new Error('No tenés permiso para editar listas de precios.');
      const editable = await db.query(`select id from public.price_list_versions where id=$1 and status='draft' for update`, [versionId]);
      if (!editable.rowCount) throw new Error('Sólo se pueden editar borradores.');
      const updates = (body as { items?: unknown }).items;
      if (!Array.isArray(updates) || updates.length === 0 || updates.length > 300) throw new Error('Los valores de la lista no tienen un formato válido.');
      for (const entry of updates as Array<{ item_id?: unknown; basic_value?: unknown; pure_installment?: unknown; cuota_1_value?: unknown; upfront_stamp_value?: unknown; normal_1?: unknown; normal_3?: unknown; ultra?: unknown; delivery_terms?: unknown; segments?: Array<{ id?: unknown; quota_value?: unknown }> }>) {
        const values = [entry.basic_value, entry.pure_installment, entry.cuota_1_value, entry.upfront_stamp_value].map(numberValue);
        const subscriptions = [entry.normal_1, entry.normal_3, entry.ultra].map(numberValue);
        if (!isUuid(entry.item_id) || values.some(value => value === null || value < 0) || subscriptions.some(value => value === null || value < 0) || !Array.isArray(entry.segments)) throw new Error('Hay un modelo con valores comerciales inválidos.');
        await db.query(`update public.price_list_item_lineage l set change_kind='changed' from public.price_list_items i join public.price_list_factory_values f on f.price_list_item_id=i.id where l.price_list_item_id=i.id and l.change_kind='kept' and i.id=$1 and i.price_list_version_id=$2 and (i.basic_value is distinct from $3::numeric or i.pure_installment is distinct from $4::numeric or f.cuota_1_value is distinct from $5::numeric or i.upfront_stamp_value is distinct from $6::numeric or i.subscription_normal_1 is distinct from $7::numeric or i.subscription_normal_3 is distinct from $8::numeric or i.subscription_ultra is distinct from $9::numeric or i.delivery_terms is distinct from $10::text)`, [entry.item_id, versionId, values[0], values[1], values[2], values[3], subscriptions[0], subscriptions[1], subscriptions[2], typeof entry.delivery_terms === 'string' ? entry.delivery_terms || null : null]);
        const saved = await db.query(`update public.price_list_items set basic_value=$1,pure_installment=$2,upfront_stamp_value=$3,subscription_normal_1=$4,subscription_normal_3=$5,subscription_ultra=$6,delivery_terms=$7 where id=$8 and price_list_version_id=$9 returning id`, [values[0], values[1], values[3], subscriptions[0], subscriptions[1], subscriptions[2], typeof entry.delivery_terms === 'string' ? entry.delivery_terms || null : null, entry.item_id, versionId]);
        if (!saved.rowCount) throw new Error('Uno de los modelos no pertenece a esta lista.');
        await db.query(`update public.price_list_factory_values set cuota_1_value=$1,updated_at=now() where price_list_item_id=$2`, [values[2], entry.item_id]);
        for (const segment of entry.segments) {
          const quota = numberValue(segment.quota_value);
          if (!isUuid(segment.id) || quota === null || quota < 0) throw new Error('Hay una cuota inválida.');
          await db.query(`update public.price_list_item_lineage l set change_kind='changed' from public.price_list_installment_segments s where l.price_list_item_id=$1 and l.change_kind='kept' and s.id=$2 and s.price_list_item_id=$1 and s.total_value is distinct from $3::numeric`, [entry.item_id, segment.id, quota]);
          const updated = await db.query(`update public.price_list_installment_segments set quota_value=$1-stamp_value where id=$2 and price_list_item_id=$3 and $1 >= stamp_value`, [quota, segment.id, entry.item_id]);
          if (!updated.rowCount) throw new Error('Uno de los tramos no pertenece al modelo.');
        }
      }
    } else if (action === 'publish') {
      if (!profile.can_manage_price_lists) throw new Error('No tenés permiso para publicar listas de precios.');
      const target = await db.query<{ brand: string }>('select brand from public.price_list_versions where id=$1', [versionId]);
      if (target.rows[0]) await lockPriceCircularBrand(db, target.rows[0].brand);
      await db.query('select public.publish_price_list_to_managers($1::uuid)', [versionId]);
    } else {
      if (profile.role !== 'gerente' || !profile.staff_member_id) throw new Error('Sólo Gerencia puede confirmar sobrepautas.');
      const confirmation = await db.query<{ id: string }>(`
        select confirmation.id from public.price_list_structure_confirmations confirmation
        join public.price_list_versions version on version.id=confirmation.price_list_version_id
        where confirmation.price_list_version_id=$1 and confirmation.manager_staff_id=$2
          and confirmation.status in ('pending','confirmed') and version.status='published_to_managers'
      `, [versionId, profile.staff_member_id]);
      if (!confirmation.rows[0]) throw new Error('No hay una lista pendiente para tu estructura.');

      if (action === 'save_subscriptions') {
        const subscriptions = (body as { subscriptions?: unknown }).subscriptions;
        if (!Array.isArray(subscriptions) || subscriptions.length === 0 || subscriptions.length > 300) throw new Error('Las suscripciones no tienen un formato válido.');
        for (const entry of subscriptions as Array<{ item_id?: unknown; normal_1?: unknown; normal_3?: unknown; ultra?: unknown }>) {
          const values = [entry.normal_1, entry.normal_3, entry.ultra].map(numberValue);
          if (!isUuid(entry.item_id) || values.some(value => value === null || value < 0)) throw new Error('Hay una suscripción inválida.');
          await db.query(`insert into public.price_list_item_confirmation_status(confirmation_id,price_list_item_id,status,confirmed_at,confirmed_by) select c.id,s.price_list_item_id,c.status,c.confirmed_at,c.confirmed_by from public.price_list_structure_confirmations c join public.price_list_item_subscriptions s on s.confirmation_id=c.id where c.id=$1 and c.status='confirmed' on conflict do nothing`, [confirmation.rows[0].id]);
          const changed = await db.query(`update public.price_list_item_confirmation_status st set status='pending',confirmed_at=null,confirmed_by=null,carried_from_confirmation_id=null from public.price_list_item_subscriptions s where st.confirmation_id=$1 and st.price_list_item_id=$2 and s.confirmation_id=st.confirmation_id and s.price_list_item_id=st.price_list_item_id and (s.normal_1 is distinct from $3::numeric or s.normal_3 is distinct from $4::numeric or s.ultra is distinct from $5::numeric) returning st.price_list_item_id`, [confirmation.rows[0].id,entry.item_id,...values]);
          if (changed.rowCount) await db.query(`update public.price_list_structure_confirmations set status='pending',confirmed_at=null,confirmed_by=null where id=$1`, [confirmation.rows[0].id]);
          const saved = await db.query(`update public.price_list_item_subscriptions set normal_1=$1,normal_3=$2,ultra=$3,updated_at=now(),updated_by=$4 where confirmation_id=$5 and price_list_item_id=$6 returning id`, [values[0], values[1], values[2], userId, confirmation.rows[0].id, entry.item_id]);
          if (!saved.rowCount) throw new Error('Uno de los planes no pertenece a tu estructura.');
        }
      } else if (action === 'save_surcharges') {
        if (!Array.isArray(body.surcharges) || body.surcharges.length === 0 || body.surcharges.length > 300) throw new Error('Las sobrepautas no tienen un formato válido.');
        for (const entry of body.surcharges as Array<{ item_id?: unknown; surcharge_amount?: unknown }>) {
          if (!isUuid(entry.item_id) || numberValue(entry.surcharge_amount) === null) throw new Error('Hay una sobrepauta inválida.');
          const saved = await db.query(`
            update public.price_list_item_surcharges surcharge
               set surcharge_amount=$1,carried_from_previous=false,updated_by=$2
              from public.price_list_items item
             where surcharge.confirmation_id=$3 and surcharge.price_list_item_id=$4 and item.id=surcharge.price_list_item_id
               and exists (select 1 from public.price_list_structure_confirmations c where c.id=surcharge.confirmation_id and c.status='pending')
               and $1 >= surcharge.surcharge_amount and $1 >= item.base_surcharge
             returning surcharge.id
          `, [entry.surcharge_amount, userId, confirmation.rows[0].id, entry.item_id]);
          if (!saved.rowCount) throw new Error('Uno de los modelos no pertenece a tu lista pendiente.');
        }
      } else if (action === 'confirm') {
        await db.query('select public.confirm_price_list_for_my_structure($1::uuid)', [versionId]);
      } else {
        throw new Error('Acción no válida.');
      }
    }
    await db.query('commit');
    return response.status(200).json({ success: true });
  } catch (error) {
    await db.query('rollback');
    return response.status(400).json({ success: false, message: error instanceof Error ? error.message : 'No se pudo procesar la lista.' });
  } finally {
    db.release();
  }
}
