import type { ApiRequest, ApiResponse } from './lib/http';
import { databasePool } from './lib/database';
import { getOperationalRole, verifySupabaseAccessToken } from './session';

const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');

// ID Ventas reconciles seller_id once. Ownership follows the seller's current team.
export const eligibleSales = `
  from public.sales_operations sale
  join public.source_sync_runs run on run.id = sale.source_sync_run_id
  join public.sellers seller on seller.id = sale.seller_id and seller.active
  join public.teams team on team.id = seller.team_id and team.active and team.is_sales_team
  join public.profiles supervisor on supervisor.id = $1 and supervisor.role = 'supervisor'
    and supervisor.team_id = team.id and supervisor.staff_member_id = team.supervisor_staff_id
  where sale.source_updated_at is not null
    and run.source_key = 'app_control_operaciones:id_ventas' and run.source_sheet = 'ID Ventas'
    and run.imported_by = 'sync-app-control-sales' and run.run_status in ('completed', 'completed_with_errors')
    and substr(sale.external_id, 1, 34) = 'app_control_operaciones:id_ventas:'
    and length(trim(substr(sale.external_id, 35))) > 0
    and not exists (select 1 from public.source_sync_errors err
      join public.source_sync_runs failed_run on failed_run.id = err.run_id
      where err.source_key = sale.external_id and failed_run.source_key = run.source_key
        and err.created_at >= sale.source_updated_at)
`;

export const listSales = `select sale.id, sale.external_id, sale.operation_date, sale.brand
  ${eligibleSales} order by sale.operation_date desc, sale.id`;
export const detailSale = `select sale.id, sale.external_id, sale.operation_date, sale.brand,
  sale.client_name, sale.model, sale.subscription_number,
  case
    when not exists (
      select 1 from public.staff_members staff where staff.id = seller.staff_member_id and staff.active
    ) then 'unavailable'
    else coalesce((
      select case when draft.seller_staff_member_id = seller.staff_member_id then 'linked' else 'conflict' end
      from public.presentation_drafts draft where draft.operation_id = sale.id
    ), 'available')
  end as draft_status,
  (select nullif(trim(staff.full_name), '')
    from public.presentation_drafts draft
    join public.staff_members staff on staff.id = draft.seller_staff_member_id and staff.active
    where draft.operation_id = sale.id and draft.seller_staff_member_id = seller.staff_member_id
  ) as cash_seller_name,
  (select draft.sales_method from public.presentation_drafts draft
    where draft.operation_id = sale.id and draft.seller_staff_member_id = seller.staff_member_id) as sales_method,
  (select draft.sales_minute_revision from public.presentation_drafts draft
    where draft.operation_id = sale.id and draft.seller_staff_member_id = seller.staff_member_id) as sales_minute_revision,
  (select draft.sales_details from public.presentation_drafts draft
    where draft.operation_id = sale.id and draft.seller_staff_member_id = seller.staff_member_id) as sales_details
  ${eligibleSales} and sale.id = $2`;

const listDrafts = `select sale.id, sale.client_name, sale.operation_date, sale.brand
  ${eligibleSales} and exists (select 1 from public.presentation_drafts draft
    where draft.operation_id = sale.id and draft.seller_staff_member_id = seller.staff_member_id)
  order by sale.operation_date desc, sale.id`;

const operationIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const draftCandidate = `
  with candidate as (
    select sale.id, seller.staff_member_id, supervisor.id as actor_id
    ${eligibleSales} and sale.id = $2 and exists (
      select 1 from public.staff_members staff
      where staff.id = seller.staff_member_id and staff.active for share
    ) for share of sale, seller, team, supervisor
  )
`;

const linkDraft = `
  ${draftCandidate}, linked as (
    insert into public.presentation_drafts as existing (operation_id, seller_staff_member_id, created_by)
    select id, staff_member_id, actor_id from candidate
    on conflict (operation_id) do update set operation_id = excluded.operation_id
      where existing.seller_staff_member_id = excluded.seller_staff_member_id
    returning operation_id, seller_staff_member_id, created_at, sales_method, sales_minute_revision, sales_details
  )
  select linked.*, nullif(trim(staff.full_name), '') as cash_seller_name
  from candidate left join linked on linked.operation_id = candidate.id
  left join public.staff_members staff on staff.id = linked.seller_staff_member_id
`;

const updateMinute = `
  ${draftCandidate}, target as (
    select draft.operation_id from candidate
    join public.presentation_drafts draft on draft.operation_id = candidate.id
      and draft.seller_staff_member_id = candidate.staff_member_id
  ), saved as (
    update public.presentation_drafts draft
    set sales_method = $3, sales_details = coalesce($5::jsonb, draft.sales_details), sales_minute_revision = draft.sales_minute_revision + 1
    from target where draft.operation_id = target.operation_id and draft.sales_minute_revision = $4
    returning draft.sales_method, draft.sales_minute_revision, draft.sales_details
  )
  select saved.* from target left join saved on true
`;

function parseSalesDetails(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const keys = ['alternatePhone', 'contractPlan', 'groupOrder', 'bonus'];
  if (Object.keys(input).length !== keys.length || !keys.every(key => typeof input[key] === 'string')) return null;
  const alternatePhone = String(input.alternatePhone).trim();
  const contractPlan = String(input.contractPlan);
  const groupOrder = String(input.groupOrder).trim();
  const bonus = String(input.bonus);
  if (alternatePhone.length > 40 || groupOrder.length > 40 ||
      !['', 'subite', 'reencauce', 'volver_ahorro', 'no_aplica'].includes(contractPlan) ||
      !['', 'chequera', 'patentamiento_8', 'sin_bonificaciones'].includes(bonus) ||
      ((!contractPlan || contractPlan === 'no_aplica') && groupOrder)) return null;
  return { alternatePhone, contractPlan, groupOrder, bonus };
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST' && req.method !== 'PATCH') return res.status(405).json({ success: false });
  const actor = await verifySupabaseAccessToken(req);
  if (!actor) return res.status(401).json({ success: false });
  if (await getOperationalRole(actor.id) !== 'supervisor') return res.status(403).json({ success: false });
  const linking = req.method === 'POST';
  const saving = req.method === 'PATCH';
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body as Record<string, unknown> : {};
  const id = linking || saving ? body.operationId : req.query?.id;
  if ((linking || saving || id !== undefined) && (typeof id !== 'string' || !operationIdPattern.test(id))) {
    return res.status(400).json({ success: false });
  }
  const { salesMethod, revision } = body;
  const details = body.salesDetails === undefined ? undefined : parseSalesDetails(body.salesDetails);
  if ((linking && Object.keys(body).length !== 1) || (saving && (
    Object.keys(body).length !== (details === undefined ? 3 : 4) || details === null ||
    typeof salesMethod !== 'string' || !['telefonica', 'presencial', 'hogar'].includes(salesMethod) ||
    typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0 || revision > 2147483646
  ))) return res.status(400).json({ success: false });
  try {
    if (saving) {
      const { rows: [minute] } = await pool.query(updateMinute, [actor.id, id, salesMethod, revision, details ? JSON.stringify(details) : null]);
      if (!minute) return res.status(404).json({ success: false });
      if (minute.sales_minute_revision === null) return res.status(409).json({ success: false });
      return res.status(200).json({ success: true, data: minute });
    }
    if (linking) {
      const { rows: [draft] } = await pool.query(linkDraft, [actor.id, id]);
      if (!draft) return res.status(404).json({ success: false });
      if (!draft.operation_id) return res.status(409).json({ success: false, message: 'El Legajo del vínculo existente requiere revisión.' });
      return res.status(200).json({ success: true, data: draft });
    }
    const result = id ? await pool.query(detailSale, [actor.id, id]) : await pool.query(req.query?.view === 'drafts' ? listDrafts : listSales, [actor.id]);
    if (id && !result.rows.length) return res.status(404).json({ success: false });
    return res.status(200).json({ success: true, data: id ? result.rows[0] : result.rows });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== '42703' && code !== '42P01') throw error;
    return res.status(503).json({ success: false, message: 'La integración de ID Ventas aún no está disponible.' });
  }
}


export async function contractFront(request: Request): Promise<Response> {
  const headers = { 'Cache-Control': 'private, no-store' };
  const reject = (status: number, message: string) => Response.json({ message }, { status, headers });
  const actor = await verifySupabaseAccessToken({ headers: { authorization: request.headers.get('authorization') ?? '' } });
  if (!actor) return reject(401, 'Tu sesión venció.');
  if (await getOperationalRole(actor.id) !== 'supervisor') return reject(403, 'Sin permiso.');
  const id = new URL(request.url).searchParams.get('id');
  if (!id || !operationIdPattern.test(id)) return reject(400, 'Venta inválida.');
  if (request.method === 'GET') {
    const { rows: [draft] } = await pool.query(
      `${draftCandidate}
       select draft.contract_front_pdf from candidate
       join public.presentation_drafts draft on draft.operation_id=candidate.id
         and draft.seller_staff_member_id=candidate.staff_member_id`,
      [actor.id, id]);
    if (!draft?.contract_front_pdf) return reject(404, 'El frente no está disponible.');
    return new Response(new Uint8Array(draft.contract_front_pdf), { headers: {
      ...headers, 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment; filename="frente-contrato.pdf"',
      'X-Content-Type-Options': 'nosniff',
    } });
  }
  if (request.method !== 'PUT') return reject(405, 'Método inválido.');
  const expected = request.headers.get('If-Match');
  if (!expected || !/^"\d{1,10}"$/.test(expected) || Number(expected.slice(1,-1)) > 2147483646) {
    return reject(400, 'Revisión inválida.');
  }
  const { rows: [sale] } = await pool.query(detailSale, [actor.id, id]);
  if (sale?.draft_status !== 'linked') return reject(404, 'El borrador no está disponible.');
  const revision = Number(expected.slice(1,-1));
  if (sale.sales_minute_revision !== revision) return reject(409, 'El borrador cambió. Volvé a abrirlo.');
  const limit = 15 * 1024 * 1024;
  if (request.headers.get('Content-Type') !== 'application/pdf' || !request.body) return reject(415, 'Seleccioná un PDF.');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        return reject(413, 'El PDF supera 15 MB.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  let front: Uint8Array;
  try {
    const { PDFDocument, PDFName } = await import('pdf-lib');
    const source = await PDFDocument.load(Buffer.concat(chunks), { updateMetadata: false });
    const document = await PDFDocument.create();
    source.getPage(0).node.delete(PDFName.of('Annots'));
    const [page] = await document.copyPages(source, [0]);
    document.addPage(page);
    front = await document.save();
  } catch {
    return reject(422, 'El PDF está protegido o su primera página no pudo leerse.');
  }
  if (front.byteLength > 4 * 1024 * 1024) return reject(413, 'El frente supera 4 MB.');
  const result = await pool.query(`
    ${draftCandidate}
    update public.presentation_drafts draft
    set contract_front_pdf=$3, sales_minute_revision=draft.sales_minute_revision+1
    from candidate where draft.operation_id=candidate.id and draft.seller_staff_member_id=candidate.staff_member_id
      and draft.sales_minute_revision=$4 returning draft.sales_minute_revision
  `, [actor.id, id, Buffer.from(front), revision]);
  return result.rowCount
    ? Response.json({ revision: result.rows[0].sales_minute_revision }, { headers })
    : reject(409, 'El borrador cambió. Volvé a abrirlo.');
}
