import type { ApiRequest, ApiResponse } from './lib/http';
import { databasePool } from './lib/database';
import { reconcileCantadas } from './lib/cantadas-sync';
import { verifySupabaseAccessToken } from './session';
import { cantadaFields, isCantadaReadOnly, type CantadaValues } from '../src/types/cantadas';

const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const size = 40;
const sourcePrefix = 'app_control_operaciones:id_ventas:';
const scope = `from public.sales_operations o
  join public.profiles actor on actor.id=$1
  left join public.teams team on team.id=o.team_id
  where starts_with(o.external_id,'app_control_operaciones:id_ventas:') and o.cantada_deleted_at is null
    and (actor.role::text in ('admin','direccion')
      or (actor.role='gerente' and actor.staff_member_id=team.manager_staff_id)
      or (actor.role='supervisor' and actor.team_id=team.id and actor.staff_member_id=team.supervisor_staff_id))`;
const fallback = `jsonb_build_object(
 'subscription',o.subscription_number,'date',o.operation_date::text,'client',o.client_name,
 'brand',o.brand,'model',o.model,'plan',o.plan_type,'origin',o.lead_source,
 'seller',journal.payload->>'vendedor','team',o.source_team_name,
 'quota',o.cuota_1_value::text,'collected',o.total_collected::text)`;

class Rejected extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function editFields(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Rejected(422, 'Revisá los campos de la operación.');
  const output: Record<string, string | number> = {};
  for (const [rawKey, field] of Object.entries(value)) {
    const key = cantadaFields.find(([key]) => key === rawKey)?.[0];
    if (!key || isCantadaReadOnly(key) || typeof field !== 'string' || field.length > 240 ||
        /^[=+@-]/.test(field.trim())) throw new Rejected(422, 'Uno de los campos no es editable o no tiene un valor válido.');
    if (key === 'quota' || key === 'collected') {
      // The edit form sends explicit decimal input, not a formatted currency cell.
      if (!/^\d{1,12}(?:[.,]\d{1,2})?$/.test(field)) throw new Rejected(422, 'Ingresá los importes sin separadores de miles.');
      output[key] = Number(field.replace(',', '.'));
    } else {
      const trimmed = field.trim();
      if ((key === 'client' || key === 'brand') && !trimmed) throw new Rejected(422, 'Cliente y marca son obligatorios.');
      if (key === 'debit' && trimmed && trimmed !== 'Sí' && trimmed !== 'No') throw new Rejected(422, 'Débito automático admite Sí o No.');
      output[key] = trimmed;
    }
  }
  if (!Object.keys(output).length) throw new Rejected(422, 'Indicá al menos un cambio.');
  return output;
}

async function changeInSheet(endpointStr: string, payload: Record<string, unknown>) {
  const endpoint = new URL(endpointStr);
  if (endpoint.origin !== 'https://script.google.com' || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || !/^\/macros\/s\/[\w-]+\/exec$/.test(endpoint.pathname)) throw Error('invalid_endpoint');
  const options = { signal: AbortSignal.timeout(20000), redirect: 'manual' as const };
  let response = await fetch(endpoint, { ...options, method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload) });
  if (response.status === 302 || response.status === 303) {
    const target = new URL(response.headers.get('location') || '', endpoint);
    if (target.origin !== 'https://script.googleusercontent.com' || target.username || target.password) throw Error('invalid_redirect');
    response = await fetch(target, options);
  }
  if (!response.ok) throw Error('producer_http');
  return response.json();
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    const identity = await verifySupabaseAccessToken(req);
    if (!identity) return res.status(401).json({ success: false });
    const actor = await pool.query('select role from public.profiles where id=$1', [identity.id]);
    const role = actor.rows[0]?.role;
    if (!['admin', 'direccion', 'gerente', 'supervisor'].includes(role)) return res.status(403).json({ success: false });
    const canEdit = role !== 'supervisor';
    const editEnabled = process.env.NAVE_CANTADAS_EDIT_ENABLED === 'true' && !!process.env.NAVE_CANTADAS_WRITE_TOKEN &&
      !!process.env.APP_CONTROL_VENTAS_URL && !!process.env.NAVE_VENTAS_EXPORT_TOKEN;
    const deleteEnabled = process.env.NAVE_CANTADAS_DELETE_ENABLED === 'true';
    if (req.method === 'GET') {
      if (req.query?.view === 'issues') {
        if (role !== 'admin' && role !== 'direccion') return res.status(403).json({ success: false });
        const result = await pool.query(
          `with latest as (
            select id,run_status,completed_at,row_count,error_count from public.source_sync_runs
            where source_key='app_control_operaciones:id_ventas' and cantadas_full_snapshot
            order by imported_at desc,id desc limit 1
          )
          select latest.*,coalesce((select jsonb_agg(jsonb_build_object('row',source_sheet_row,'code',error_code))
            from public.source_sync_errors where run_id=latest.id),'[]'::jsonb) as issues from latest`);
        return res.status(200).json({ success: true, latest: result.rows[0] ?? null });
      }
      const search = typeof req.query?.q === 'string' ? req.query.q.trim().slice(0, 150) : '';
      const brand = typeof req.query?.brand === 'string' ? req.query.brand.slice(0, 80) : '';
      const rawPage = Number(req.query?.page);
      const page = Number.isSafeInteger(rawPage) ? Math.max(0, Math.min(500, rawPage)) : 0;
      // Snapshot search is server-side. DNI never leaves the API in list responses.
      const filter = `and ($2='' or o.client_name ilike '%'||$2||'%' or o.subscription_number ilike '%'||$2||'%' or
            o.client_dni ilike '%'||$2||'%' or o.cantada_source->>'dni' ilike '%'||$2||'%')
            and ($3='' or upper(btrim(o.brand))=$3)`;
      const [rows, brands] = await Promise.all([
        pool.query<{ id: string; revision: string | null; fields: CantadaValues }>(
          `select o.id,o.cantada_source->>'revision' revision,coalesce(o.cantada_source->'fields',${fallback}) as fields
           ${scope.replace('  where ', "  left join public.parte_diario_submissions journal on journal.operation_id=o.id\n  where ")}
           ${filter} order by o.operation_date desc,o.id desc limit $4 offset $5`,
          [identity.id, search, brand, size + 1, page * size]),
        pool.query<{ brand: string }>(`select distinct upper(btrim(o.brand)) brand ${scope} order by 1`, [identity.id]),
      ]);
      return res.status(200).json({ success: true, rows: rows.rows.slice(0, size), more: rows.rows.length > size,
        brands: brands.rows.map(row => row.brand), canEdit, editEnabled, deleteEnabled });
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false });
    if (!canEdit) return res.status(403).json({ success: false });
    const body = req.body as { id?: string; intent?: string; action?: string; revision?: string; fields?: unknown } | undefined;
    if (!body?.id || !uuid.test(body.id) || !body.intent || !uuid.test(body.intent)) throw new Rejected(400, 'Operación inválida.');
    const action = body.action;
    if (action !== 'edit' && action !== 'delete') throw new Rejected(400, 'Acción inválida.');
    if (action === 'edit' ? !editEnabled : !deleteEnabled) throw new Rejected(503, 'Esta acción aún requiere habilitación.');
    const fields = action === 'edit' ? editFields(body.fields) : null;
    const database = await pool.connect();
    let externalId: string;
    try {
      await database.query('begin');
      const operation = await database.query(
        `select o.external_id,o.cantada_source,o.status
         ${scope} and actor.role::text in ('admin','direccion','gerente') and o.id=$2
         for update of o for share of actor`, [identity.id, body.id]);
      const row = operation.rows[0];
      if (!row) throw new Rejected(404, 'La venta ya no está disponible dentro de tu estructura.');
      externalId = row.external_id;
      const prior = await database.query(
        `select applied_at,action,actor_id,operation_id,after_value,
                requested is not distinct from $2::jsonb as same_request
           from public.cantada_changes where id=$1`,
        [body.intent, fields ? JSON.stringify({ revision: body.revision, fields }) : null]);
      if (prior.rowCount) {
        const existing = prior.rows[0];
        if (existing.actor_id !== identity.id || existing.operation_id !== body.id || existing.action !== action || !existing.same_request) {
          throw new Rejected(409, 'El intento ya está asociado a otra acción.');
        }
        if (existing.applied_at) {
          if (existing.after_value?.rejected) throw new Rejected(409, 'ID Ventas rechazó esta edición. Volvé a abrir la venta.');
          await database.query('commit');
          return res.status(200).json({ success: true });
        }
      } else {
        if (action === 'edit' && (!body.revision || body.revision !== row.cantada_source?.revision)) {
          throw new Rejected(409, 'La venta cambió en ID Ventas. Actualizá la vista.');
        }
        await database.query(
          `insert into public.cantada_changes(id,operation_id,actor_id,action,before_value,requested)
           values ($1,$2,$3,$4,$5::jsonb,$6::jsonb)`,
          [body.intent, body.id, identity.id, action, JSON.stringify({ source: row.cantada_source, status: row.status }),
            fields ? JSON.stringify({ revision: body.revision, fields }) : null]);
      }
      if (action === 'delete') {
        const pending = await database.query(
          "select 1 from public.cantada_changes where operation_id=$1 and action='edit' and applied_at is null", [body.id]);
        if (pending.rowCount) throw new Rejected(409, 'La operación tiene una edición pendiente de conciliación.');
        await database.query("update public.sales_operations set status='caido', cantada_deleted_at=now() where id=$1", [body.id]);
        await database.query("update public.cantada_changes set applied_at=now(),after_value=jsonb_build_object('status','caido') where id=$1", [body.intent]);
      }
      await database.query('commit');
    } catch (error) {
      await database.query('rollback').catch(() => undefined);
      if ((error as { code?: string }).code === '23505') throw new Rejected(409, 'Ya hay una edición pendiente para esta venta.');
      throw error;
    } finally { database.release(); }

    if (action === 'delete') return res.status(200).json({ success: true });
    const endpoint = process.env.APP_CONTROL_VENTAS_URL!;
    const sourceId = externalId.slice(sourcePrefix.length);
    const confirmation = await changeInSheet(endpoint, {
      action: 'editCantada', token: process.env.NAVE_CANTADAS_WRITE_TOKEN!, idVenta: sourceId,
      revision: body.revision, fields,
    });
    if (confirmation?.status !== 'success' || confirmation.data?.idVenta !== sourceId) {
      const reason = typeof confirmation?.message === 'string' ? confirmation.message.replace(/^Error:\s*/, '') : '';
      if (['cantadas_stale_revision','cantadas_duplicate','cantadas_invalid_field','cantadas_ambiguous_identity','cantadas_client_required'].includes(reason)) {
        // The producer rejected before any cell write. Release the edit but keep its audit record.
        await pool.query(
          `update public.cantada_changes set applied_at=now(),after_value=jsonb_build_object('rejected',$2::text)
            where id=$1 and applied_at is null`, [body.intent, reason]);
        throw new Rejected(409, 'ID Ventas rechazó la edición. Revisá los datos y volvé a abrir la venta.');
      }
      throw new Rejected(502, 'No se confirmó el cambio en ID Ventas. Reintentá esta misma edición.');
    }
    const run = await reconcileCantadas({ endpoint, exportToken: process.env.NAVE_VENTAS_EXPORT_TOKEN!, sourceId, expected: fields ?? undefined });
    if (run.errors) throw new Rejected(409, 'El cambio en ID Ventas requiere conciliación antes de confirmarse en OP Cantadas.');
    const audited = await pool.query(
      `update public.cantada_changes audit set applied_at=now(),after_value=sale.cantada_source
         from public.sales_operations sale join public.app_control_sale_receipts receipt on receipt.operation_id=sale.id
        where audit.id=$1 and receipt.run_id=$2 and sale.id=audit.operation_id returning audit.id`, [body.intent, run.runId]);
    if (!audited.rowCount) throw new Rejected(502, 'La edición requiere conciliación. Reintentá el mismo cambio.');
    return res.status(200).json({ success: true });
  } catch (error) {
    if (error instanceof Rejected) return res.status(error.status).json({ success: false, message: error.message });
    return res.status(503).json({ success: false, message: 'No se pudo completar la operación. Conservá los datos del intento.' });
  }
}
