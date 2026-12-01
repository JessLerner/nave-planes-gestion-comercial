import { preparePriceListUpdate, type PlanDecision } from '../src/services/prices/priceListUpdate';
import type { PoolClient } from 'pg';

type Incoming = { id: string; document_id: string; data: PriceData };
export type PriceData = { source_key: string; model: string; plan_type: string; total_installments: number; basic_value: number; pure_installment: number; cuota_1_value: number; upfront_stamp_value: number; base_surcharge: number; delivery_terms: string | null; segments: Array<{ installment_from: number; installment_to: number; quota_value: number; stamp_value?: number; source_label?: string | null }> };
const isUuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value);
const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function validateData(value: unknown): value is PriceData {
  if (!value || typeof value !== 'object') return false;
  const data = value as PriceData;
  return typeof data.source_key === 'string' && !!data.source_key && typeof data.model === 'string' && !!data.model
    && typeof data.plan_type === 'string' && !!data.plan_type && Number.isInteger(data.total_installments) && data.total_installments > 0
    && [data.basic_value, data.pure_installment, data.cuota_1_value, data.upfront_stamp_value, data.base_surcharge].every(finite)
    && data.base_surcharge > 0 && (data.delivery_terms === null || typeof data.delivery_terms === 'string')
    && Array.isArray(data.segments) && data.segments.length > 0 && data.segments.every(segment => Number.isInteger(segment.installment_from) && Number.isInteger(segment.installment_to) && segment.installment_from > 0 && segment.installment_to >= segment.installment_from && finite(segment.quota_value) && (segment.stamp_value === undefined || finite(segment.stamp_value)));
}

export async function createPriceListUpdateDraft(db: PoolClient, input: { userId: string; baseVersionId: unknown; mode: unknown; confirmFullReplacement?: unknown; decisions: unknown; incoming: unknown }) {
  if (!isUuid(input.baseVersionId) || (input.mode !== 'partial' && input.mode !== 'full') || !Array.isArray(input.decisions) || !Array.isArray(input.incoming)) throw new Error('La actualización no tiene un formato válido.');
  if (input.incoming.length > 300 || input.decisions.length > 600) throw new Error('La actualización excede el límite permitido.');
  const incoming = input.incoming as Incoming[];
  if (!incoming.every(row => typeof row?.id === 'string' && row.id && isUuid(row.document_id) && validateData(row.data))) throw new Error('Cada plan modificado debe incluir datos completos y una fuente oficial válida.');
  const version = await db.query<{ id: string; brand: string; name: string; effective_date: string; source_currency: string; display_currency: string; exchange_rate: number | null; exchange_rate_source: string | null; exchange_rate_overridden: boolean }>(`select id,brand,name,effective_date,source_currency,display_currency,exchange_rate,exchange_rate_source,exchange_rate_overridden from public.price_list_versions where id=$1 and status='published_to_managers' for update`, [input.baseVersionId]);
  if (!version.rows[0]) throw new Error('La versión base dejó de estar vigente; recargá antes de guardar.');
  const baseVersion = version.rows[0];
  const newer = await db.query(`select 1 from public.price_list_versions where brand=$1 and ((status='published_to_managers' and (effective_date,version_number) > ((select effective_date from public.price_list_versions where id=$2),(select version_number from public.price_list_versions where id=$2))) or (based_on_version_id=$2 and status='draft')) limit 1`, [baseVersion.brand, baseVersion.id]);
  if (newer.rowCount) throw new Error('Existe una versión posterior vigente; recargá antes de guardar.');
  // A PoolClient executes one query at a time; keep this deliberately serial so
  // the transaction works with pg v9 as well as the current driver.
  const items = await db.query<any>(`select item.*, factory.cuota_1_value from public.price_list_items item join public.price_list_factory_values factory on factory.price_list_item_id=item.id where item.price_list_version_id=$1 order by item.sort_order,item.id`, [baseVersion.id]);
  const segments = await db.query<any>(`select * from public.price_list_installment_segments where price_list_item_id in (select id from public.price_list_items where price_list_version_id=$1) order by sort_order,id`, [baseVersion.id]);
  const sources = await db.query<{ commercial_document_id: string }>(`select commercial_document_id from public.price_list_sources where price_list_version_id=$1`, [baseVersion.id]);
  if (!items.rowCount) throw new Error('La versión base no tiene planes para actualizar.');
  const allowedDocuments = new Set(sources.rows.map(row => row.commercial_document_id));
  if (!incoming.every(row => allowedDocuments.has(row.document_id))) throw new Error('La fuente de cada importe debe pertenecer a la versión oficial base.');
  const byItem = new Map<string, any[]>(); for (const segment of segments.rows) byItem.set(segment.price_list_item_id, [...(byItem.get(segment.price_list_item_id) || []), segment]);
  const base = { id: baseVersion.id, brand: baseVersion.brand, items: items.rows.map(item => ({ id: item.id, data: { source_key: item.source_key, model: item.model, plan_type: item.plan_type, total_installments: item.total_installments, basic_value: Number(item.basic_value), pure_installment: Number(item.pure_installment), cuota_1_value: Number(item.cuota_1_value), upfront_stamp_value: Number(item.upfront_stamp_value), base_surcharge: Number(item.base_surcharge), delivery_terms: item.delivery_terms, segments: (byItem.get(item.id) || []).map(segment => ({ installment_from: segment.installment_from, installment_to: segment.installment_to, quota_value: Number(segment.quota_value), stamp_value: Number(segment.stamp_value), source_label: segment.source_label })) }, source: { versionId: baseVersion.id, documentId: null } })) };
  const plan = preparePriceListUpdate({ base, incoming: incoming.map(row => ({ id: row.id, data: { ...row.data, segments: row.data.segments.map(segment => ({ ...segment, stamp_value: segment.stamp_value || 0, source_label: segment.source_label || null })) }, documentId: row.document_id })), mode: input.mode, confirmFullReplacement: input.confirmFullReplacement === true, decisions: input.decisions as PlanDecision[] });
  const nextNumber = await db.query<{ value: number }>(`select coalesce(max(version_number),0)+1 as value from public.price_list_versions where brand=$1 and effective_date=$2`, [baseVersion.brand, baseVersion.effective_date]);
  const created = await db.query<{ id: string }>(`insert into public.price_list_versions(brand,name,effective_date,version_number,status,source_currency,display_currency,exchange_rate,exchange_rate_source,exchange_rate_overridden,created_by,based_on_version_id,update_mode) values($1,$2,$3,$4,'draft',$5,$6,$7,$8,$9,$10,$11,$12) returning id`, [baseVersion.brand, `${baseVersion.name} · actualización`, baseVersion.effective_date, nextNumber.rows[0].value, baseVersion.source_currency, baseVersion.display_currency, baseVersion.exchange_rate, baseVersion.exchange_rate_source, baseVersion.exchange_rate_overridden, input.userId, baseVersion.id, input.mode]);
  const newVersionId = created.rows[0].id;
  await db.query(`insert into public.price_list_sources(price_list_version_id,commercial_document_id,source_order) select $1,commercial_document_id,source_order from public.price_list_sources where price_list_version_id=$2`, [newVersionId, baseVersion.id]);
  const changeByResult = new Map(plan.changes.map(change => [change.incomingId || change.baseId!, change]));
  const incomingById = new Map(incoming.map(row => [row.id, row]));
  for (const [sortOrder, result] of plan.items.entries()) {
    const change = changeByResult.get(result.id)!; const incomingRow = change.incomingId ? incomingById.get(change.incomingId) : undefined; const data = result.data;
    const saved = await db.query<{ id: string }>(`insert into public.price_list_items(price_list_version_id,source_key,model,plan_type,total_installments,basic_value,pure_installment,upfront_stamp_value,base_surcharge,delivery_terms,sort_order) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`, [newVersionId,data.source_key,data.model,data.plan_type,data.total_installments,data.basic_value,data.pure_installment,data.upfront_stamp_value,data.base_surcharge,data.delivery_terms,sortOrder]);
    if (change.baseId) await db.query(`update public.price_list_items destination set subscription_normal_1=case when $3 then source.subscription_normal_1 else destination.subscription_normal_1 end,subscription_normal_3=case when $3 then source.subscription_normal_3 else destination.subscription_normal_3 end,subscription_ultra=case when $3 then source.subscription_ultra else destination.subscription_ultra end,source_details=source.source_details from public.price_list_items source where destination.id=$1 and source.id=$2`, [saved.rows[0].id, change.baseId, change.action === 'kept']);
    await db.query(`insert into public.price_list_factory_values(price_list_item_id,cuota_1_value) values($1,$2)`, [saved.rows[0].id,data.cuota_1_value]);
    await db.query(`insert into public.price_list_item_lineage(price_list_item_id,base_price_list_item_id,change_kind,source_document_id,decision) values($1,$2,$3,$4,$5::jsonb)`, [saved.rows[0].id, change.baseId || null, change.action, incomingRow?.document_id || null, JSON.stringify(change)]);
    for (const [segmentOrder, segment] of data.segments.entries()) await db.query(`insert into public.price_list_installment_segments(price_list_item_id,installment_from,installment_to,quota_value,stamp_value,source_label,sort_order) values($1,$2,$3,$4,$5,$6,$7)`, [saved.rows[0].id,segment.installment_from,segment.installment_to,segment.quota_value,segment.stamp_value || 0,segment.source_label || null,segmentOrder]);
  }
  return { id: newVersionId };
}
