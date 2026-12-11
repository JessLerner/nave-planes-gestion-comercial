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
  (select draft.sales_method from public.presentation_drafts draft
    where draft.operation_id = sale.id and draft.seller_staff_member_id = seller.staff_member_id) as sales_method,
  (select draft.sales_minute_revision from public.presentation_drafts draft
    where draft.operation_id = sale.id and draft.seller_staff_member_id = seller.staff_member_id) as sales_minute_revision,
  (select draft.tender_contact_method from public.presentation_drafts draft
    where draft.operation_id = sale.id and draft.seller_staff_member_id = seller.staff_member_id) as tender_contact_method,
  (select draft.tender_minute_revision from public.presentation_drafts draft
    where draft.operation_id = sale.id and draft.seller_staff_member_id = seller.staff_member_id) as tender_minute_revision
  ${eligibleSales} and sale.id = $2`;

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
    returning operation_id, seller_staff_member_id, created_at, sales_method, sales_minute_revision, tender_contact_method, tender_minute_revision
  )
  select linked.*
  from candidate left join linked on linked.operation_id = candidate.id
`;

const minuteFields = {
  salesMethod: { column: 'sales_method', revision: 'sales_minute_revision', options: ['telefonica', 'presencial', 'hogar'] },
  contactMethod: { column: 'tender_contact_method', revision: 'tender_minute_revision', options: ['whatsapp', 'llamada', 'otros'] },
};

const updateMinute = (field: keyof typeof minuteFields) => `
  ${draftCandidate}, target as (
    select draft.operation_id from candidate
    join public.presentation_drafts draft on draft.operation_id = candidate.id
      and draft.seller_staff_member_id = candidate.staff_member_id
  ), saved as (
    update public.presentation_drafts draft
    set ${minuteFields[field].column} = $3, ${minuteFields[field].revision} = draft.${minuteFields[field].revision} + 1
    from target where draft.operation_id = target.operation_id and draft.${minuteFields[field].revision} = $4
    returning draft.${minuteFields[field].column}, draft.${minuteFields[field].revision}
  )
  select saved.* from target left join saved on true
`;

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
  const field = Object.hasOwn(body, 'contactMethod') ? 'contactMethod' : 'salesMethod';
  const value = body[field];
  const { revision } = body;
  if ((linking && Object.keys(body).length !== 1) || (saving && (
    Object.keys(body).length !== 3 ||
    typeof value !== 'string' || !minuteFields[field].options.includes(value) ||
    typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0 || revision > 2147483646
  ))) return res.status(400).json({ success: false });
  try {
    if (saving) {
      const { rows: [minute] } = await pool.query(updateMinute(field), [actor.id, id, value, revision]);
      if (!minute) return res.status(404).json({ success: false });
      if (minute[minuteFields[field].revision] === null) return res.status(409).json({ success: false });
      return res.status(200).json({ success: true, data: minute });
    }
    if (linking) {
      const { rows: [draft] } = await pool.query(linkDraft, [actor.id, id]);
      if (!draft) return res.status(404).json({ success: false });
      if (!draft.operation_id) return res.status(409).json({ success: false, message: 'El Legajo del vínculo existente requiere revisión.' });
      return res.status(200).json({ success: true, data: draft });
    }
    const result = id ? await pool.query(detailSale, [actor.id, id]) : await pool.query(listSales, [actor.id]);
    if (id && !result.rows.length) return res.status(404).json({ success: false });
    return res.status(200).json({ success: true, data: id ? result.rows[0] : result.rows });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== '42703' && code !== '42P01') throw error;
    return res.status(503).json({ success: false, message: 'La integración de ID Ventas aún no está disponible.' });
  }
}
