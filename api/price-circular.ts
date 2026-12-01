import type { PoolClient } from 'pg';
import { applyCircularFields, isCircularDate, normalizePlanIdentity, reviewedSegments, segmentFields, type CircularFieldHistory, type CircularSegment } from '../src/services/prices/priceCircular';
import { createPriceListUpdateDraft } from './price-list-update';

type Segment = CircularSegment;
const MAX_INSTALLMENTS = 1200;
type CircularValues = {
  model: string; planType: string; totalInstallments: number; basicValue: number;
  pureInstallment: number; cuota1Value: number; upfrontStampValue: number;
  deliveryTerms: string | null; segments: Segment[];
};
type LegacyMatch = { sourceKey: string; issuedOn: string; documentId: string };
type CircularRow = { planIdentity: string; fields: Partial<CircularValues>; legacy?: LegacyMatch; confirmNew?: boolean };
type PlanDetails = { circularIdentity?: string; circularHistory?: CircularFieldHistory };
type StoredPlan = {
  id: string; source_key: string; sort_order: number; model: string; plan_type: string; total_installments: number;
  basic_value: string; pure_installment: string; cuota_1_value: string;
  upfront_stamp_value: string; delivery_terms: string | null; source_details: PlanDetails;
};

const numeric = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function validSegment(segment: Segment) {
  return segment && Number.isInteger(segment.from) && Number.isInteger(segment.to)
    && segment.from >= 2 && segment.to >= segment.from && segment.to <= MAX_INSTALLMENTS && numeric(segment.quotaValue)
    && (segment.stampValue === undefined || numeric(segment.stampValue));
}

function validFields(fields: Partial<CircularValues>) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields) || !Object.keys(fields).length) return false;
  return Object.entries(fields).every(([field, value]) => {
    switch (field) {
      case 'model': case 'planType': return typeof value === 'string' && !!value.trim();
      case 'totalInstallments': return Number.isInteger(value) && Number(value) > 1 && Number(value) <= MAX_INSTALLMENTS;
      case 'deliveryTerms': return value === null || typeof value === 'string';
      case 'segments': return Array.isArray(value) && value.length > 0 && value.every(validSegment);
      case 'basicValue': case 'pureInstallment': case 'cuota1Value': case 'upfrontStampValue': return numeric(value);
      default: return false;
    }
  });
}

export async function lockPriceCircularBrand(db: PoolClient, brand: string) {
  await db.query('select pg_advisory_xact_lock(hashtext($1))', ['price-circular:' + brand]);
}

export async function importPriceCircular(db: PoolClient, userId: string, brand: string, input: {
  issued_on?: unknown; effective_date?: unknown; base_surcharge?: unknown; items?: unknown; expected_base_version_id?: unknown;
  document?: { filename?: unknown; path?: unknown; mime_type?: unknown; byte_size?: unknown };
}) {
  const { issued_on: issuedOn, effective_date: effectiveDate, document } = input;
  if (!isCircularDate(issuedOn) || !isCircularDate(effectiveDate)) throw new Error('Revisá la fecha de emisión y la vigencia.');
  if (!document || typeof document.filename !== 'string' || !document.filename.trim() || typeof document.path !== 'string'
    || !document.path.startsWith('price-lists/') || document.mime_type !== 'application/pdf' || !numeric(document.byte_size) || !document.byte_size) {
    throw new Error('Adjuntá el PDF oficial de la circular.');
  }
  if (!Array.isArray(input.items) || !input.items.length || input.items.length > 300) throw new Error('La circular no contiene planes revisados.');
  const incoming = new Map<string, CircularRow>();
  for (const row of input.items as CircularRow[]) {
    const identity = typeof row?.planIdentity === 'string' ? normalizePlanIdentity(row.planIdentity) : '';
    if (!identity || incoming.has(identity) || !validFields(row.fields)) throw new Error('Revisá las identidades repetidas o incompletas y los campos de cada plan.');
    const fields = { ...row.fields };
    if (fields.segments) fields.segments = fields.segments.map(segment => ({
      from: segment.from, to: segment.to, quotaValue: segment.quotaValue, stampValue: segment.stampValue ?? 0,
    })).sort((a, b) => a.from - b.from);
    if (row.legacy && (typeof row.legacy.sourceKey !== 'string' || !isCircularDate(row.legacy.issuedOn)
      || typeof row.legacy.documentId !== 'string' || !/^[a-f0-9-]{36}$/i.test(row.legacy.documentId))) {
      throw new Error('Revisá la fecha y la fuente del plan base.');
    }
    incoming.set(identity, { ...row, fields });
  }

  await lockPriceCircularBrand(db, brand);
  const published = await db.query<{ id: string; effective_date: string }>(`select id,effective_date::text from public.price_list_versions
    where brand=$1 and status='published_to_managers' order by effective_date desc,version_number desc limit 1 for update`, [brand]);
  const base = published.rows[0];
  const drafts = await db.query<{ id: string; based_on_version_id: string | null }>(`select v.id,v.based_on_version_id from public.price_list_versions v
    where v.brand=$1 and v.status='draft' order by v.id for update`, [brand]);
  if (drafts.rows.length > 1 || (drafts.rows[0] && drafts.rows[0].based_on_version_id !== (base?.id ?? null))) {
    throw new Error('Hay borradores que requieren revisión. Identificá el borrador vigente antes de aplicar la circular.');
  }

  const reviewedBase = input.expected_base_version_id;
  if (reviewedBase !== undefined && reviewedBase !== (drafts.rows[0]?.id || base?.id || '')
    && reviewedBase !== drafts.rows[0]?.based_on_version_id) {
    throw new Error('La lista base cambió. Actualizá el módulo y revisá las correspondencias antes de guardar.');
  }

  let versionId = drafts.rows[0]?.id;
  const clonedPublished = !versionId && Boolean(base);
  if (!versionId && base) {
    versionId = (await createPriceListUpdateDraft(db, {
      userId, baseVersionId: base.id, mode: 'partial', decisions: [], incoming: [],
    })).id;
  }
  if (!versionId) {
    const created = await db.query<{ id: string }>(`insert into public.price_list_versions
      (brand,name,effective_date,version_number,created_by)
      select $1,$2,$3,coalesce(max(version_number),0)+1,$4 from public.price_list_versions where brand=$1 and effective_date=$3 returning id`,
    [brand, 'Lista ' + brand + ' ' + effectiveDate, effectiveDate, userId]);
    versionId = created.rows[0].id;
  }

  const stored = await db.query<StoredPlan>(`select i.*, f.cuota_1_value from public.price_list_items i
    join public.price_list_factory_values f on f.price_list_item_id=i.id where i.price_list_version_id=$1 order by i.sort_order`, [versionId]);
  const identified = stored.rows.filter(row => row.source_details.circularIdentity);
  const byIdentity = new Map(identified.map(row => [normalizePlanIdentity(row.source_details.circularIdentity!), row]));
  const legacyPlans = new Map(stored.rows.filter(row => !row.source_details.circularIdentity).map(row => [row.source_key, row]));
  const linkedSources = await db.query<{ commercial_document_id: string; issued_on: string | null }>(`select s.commercial_document_id,d.metadata->>'issued_on' as issued_on
    from public.price_list_sources s join public.commercial_documents d on d.id=s.commercial_document_id where s.price_list_version_id=$1`, [versionId]);
  const priorSources = new Map(linkedSources.rows.map(row => [row.commercial_document_id, row]));
  if (byIdentity.size !== identified.length) throw new Error('La lista base tiene identidades de plan duplicadas.');
  const object = await db.query('select 1 from storage.objects where bucket_id=$1 and name=$2 and owner_id=$3', ['commercial-documents', document.path, userId]);
  if (!object.rowCount) throw new Error('No se encontró el PDF cargado por tu sesión.');
  const source = await db.query<{ id: string }>(`insert into public.commercial_documents
    (original_filename,storage_path,mime_type,byte_size,confirmed_brand,effective_date,document_type,uploaded_by,metadata)
    values($1,$2,$3,$4,$5,$6,'price_list',$7,jsonb_build_object('issued_on',$8::text)) on conflict(storage_path) do nothing returning id`,
  [document.filename, document.path, document.mime_type, document.byte_size, brand, effectiveDate, userId, issuedOn]);
  const existingSource = source.rows[0] ? source : await db.query<{ id: string }>(`select id from public.commercial_documents
    where storage_path=$1 and confirmed_brand=$2 and metadata->>'issued_on'=$3 and document_type='price_list'`, [document.path, brand, issuedOn]);
  const documentId = existingSource.rows[0]?.id;
  if (!documentId) throw new Error('La fuente registrada tiene otra marca o fecha. Revisá la circular.');
  await db.query(`insert into public.price_list_sources(price_list_version_id,commercial_document_id,source_order)
    select $1,$2,coalesce(max(source_order),0)+1 from public.price_list_sources where price_list_version_id=$1 on conflict do nothing`, [versionId, documentId]);

  let recordedChange = !priorSources.has(documentId);
  let sortOrder = Math.max(-1, ...stored.rows.map(row => row.sort_order)) + 1;
  const reconciled = new Set<string>();
  for (const [identity, { fields, legacy, confirmNew }] of incoming) {
    let row = byIdentity.get(identity);
    if (legacy) {
      const match = legacyPlans.get(legacy.sourceKey);
      if (row || !match || reconciled.has(match.id) || !priorSources.has(legacy.documentId)) {
        throw new Error('La correspondencia histórica o su fuente es ambigua para ' + identity + '.');
      }
      const previousIssue = priorSources.get(legacy.documentId)?.issued_on;
      if (previousIssue && previousIssue !== legacy.issuedOn) throw new Error('La fecha previa no coincide con la fuente de ' + identity + '.');
      row = match;
      reconciled.add(match.id);
    }
    if (!row && stored.rows.length && confirmNew !== true) {
      throw new Error('Confirmá la identidad de ' + identity + ' en la lista base o indicá que es un plan nuevo.');
    }
    const current: Partial<CircularValues> = row ? {
      model: row.model, planType: row.plan_type, totalInstallments: row.total_installments,
      basicValue: Number(row.basic_value), pureInstallment: Number(row.pure_installment), cuota1Value: Number(row.cuota_1_value),
      upfrontStampValue: Number(row.upfront_stamp_value), deliveryTerms: row.delivery_terms,
    } : {};
    if (row && (fields.segments || fields.totalInstallments || legacy)) {
      const segments = await db.query<{ installment_from: number; installment_to: number; quota_value: string; stamp_value: string }>(
        'select installment_from,installment_to,quota_value,stamp_value from public.price_list_installment_segments where price_list_item_id=$1 order by installment_from',
        [row.id]);
      current.segments = segments.rows.map(segment => ({
        from: segment.installment_from, to: segment.installment_to, quotaValue: Number(segment.quota_value), stampValue: Number(segment.stamp_value),
      }));
    }
    const { segments: currentSegments, ...currentValues } = current;
    const { segments: incomingSegments, ...incomingValues } = fields;
    const currentFields = { ...currentValues, ...segmentFields(currentSegments || []) };
    const incomingFields = { ...incomingValues, ...segmentFields(incomingSegments || []) };
    const baseline = legacy ? applyCircularFields<Record<string, unknown>>({}, {}, currentFields, legacy).history : row?.source_details.circularHistory || {};
    const resolved = applyCircularFields<Record<string, unknown>>(currentFields, baseline, incomingFields, { issuedOn, documentId }, identity);
    recordedChange ||= Boolean(legacy) || Object.entries(resolved.history).some(([key, entries]) => entries.length !== baseline[key]?.length);
    const { changed, history } = resolved;
    const data = resolved.data as Partial<CircularValues>;
    const segmentsChanged = changed.includes('totalInstallments')
      || changed.some(field => field.startsWith('cuota:') && Number(field.slice(6)) <= Number(data.totalInstallments));
    if (segmentsChanged && data.totalInstallments) data.segments = reviewedSegments(resolved.data, data.totalInstallments);
    const details = JSON.stringify({ ...row?.source_details, circularIdentity: identity, circularHistory: history });
    let itemId = row?.id;
    if (!itemId) {
      if (!data.model || !data.planType || !data.totalInstallments || !data.basicValue || !data.pureInstallment || !data.cuota1Value
        || !data.segments?.length || !numeric(input.base_surcharge) || !input.base_surcharge) throw new Error('Completá los valores iniciales del plan ' + identity + '.');
      const inserted = await db.query<{ id: string }>(`insert into public.price_list_items
        (price_list_version_id,source_key,model,plan_type,total_installments,basic_value,pure_installment,upfront_stamp_value,base_surcharge,delivery_terms,sort_order,source_details)
        values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb) returning id`,
      [versionId, 'circular:' + identity, data.model, data.planType, data.totalInstallments, data.basicValue, data.pureInstallment,
        data.upfrontStampValue ?? 0, input.base_surcharge, data.deliveryTerms ?? null, sortOrder++, details]);
      itemId = inserted.rows[0].id;
      await db.query('insert into public.price_list_factory_values(price_list_item_id,cuota_1_value) values($1,$2)', [itemId, data.cuota1Value]);
      await db.query(`insert into public.price_list_item_lineage(price_list_item_id,change_kind,source_document_id,decision)
        values($1,'added',$2,$3::jsonb)`, [itemId, documentId, JSON.stringify({ fields: changed })]);
    } else {
      await db.query(`update public.price_list_items set model=$2,plan_type=$3,total_installments=$4,basic_value=$5,
        pure_installment=$6,upfront_stamp_value=$7,delivery_terms=$8,source_details=$9::jsonb where id=$1`,
      [itemId, data.model, data.planType, data.totalInstallments, data.basicValue, data.pureInstallment, data.upfrontStampValue, data.deliveryTerms, details]);
      if (changed.includes('cuota1Value')) await db.query('update public.price_list_factory_values set cuota_1_value=$2 where price_list_item_id=$1', [itemId, data.cuota1Value]);
      if (changed.some(field => !field.startsWith('cuota:') || Number(field.slice(6)) <= Number(data.totalInstallments))) await db.query(`update public.price_list_item_lineage set change_kind=case when change_kind='kept' then 'changed' else change_kind end,
        source_document_id=$2,decision=$3::jsonb where price_list_item_id=$1`, [itemId, documentId, JSON.stringify({ fields: changed })]);
    }
    if (segmentsChanged) {
      const finalSegments = data.segments || [];
      const starts = finalSegments.map(segment => segment.from);
      const ends = finalSegments.map(segment => segment.to);
      await db.query(`delete from public.price_list_installment_segments segment where price_list_item_id=$1
        and not exists (select 1 from unnest($2::int[],$3::int[]) as kept(start_at,end_at)
          where (segment.installment_from,segment.installment_to)=(kept.start_at,kept.end_at))`, [itemId, starts, ends]);
      for (const [index, segment] of finalSegments.entries()) {
        await db.query(`insert into public.price_list_installment_segments
          (price_list_item_id,installment_from,installment_to,quota_value,stamp_value,sort_order) values($1,$2,$3,$4,$5,$6)
          on conflict (price_list_item_id,installment_from,installment_to) do update
          set quota_value=excluded.quota_value,stamp_value=excluded.stamp_value,sort_order=excluded.sort_order`,
        [itemId, segment.from, segment.to, segment.quotaValue, segment.stampValue ?? 0, index]);
      }
    }
  }
  if (clonedPublished && base && !recordedChange) {
    await db.query("delete from public.price_list_versions where id=$1 and status='draft'", [versionId]);
    return base.id;
  }
  return versionId;
}
