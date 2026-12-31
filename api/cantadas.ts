import type { ApiRequest, ApiResponse } from './lib/http';
import { databasePool } from './lib/database';
import { reconcileCantadas } from './lib/cantadas-sync';
import { verifySupabaseAccessToken } from './session';
import { cantadaFields, isCantadaReadOnly, type CantadaValues } from '../src/types/cantadas';
import { parseDate } from '../supabase/functions/sync-app-control-sales/sales-utils';

const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const size = 40;
const sourcePrefix = 'app_control_operaciones:id_ventas:';
const lockCalendar = "select pg_advisory_xact_lock(hashtext('naveplan.commercial.calendar'))";
const closedPeriod = (date: string) => `exists (select 1 from public.monthly_config closed
  where ${date} between closed.start_date and closed.end_date
    and (closed.commercial_closed_at is not null or closed.end_date < (clock_timestamp() at time zone 'America/Argentina/Buenos_Aires')::date))`;
const scope = `from public.sales_operations o
  join public.profiles actor on actor.id=$1
  left join public.sellers current_seller on current_seller.id=o.seller_id and current_seller.active
    and o.team_id is null and o.cantada_source is not null
  left join public.staff_members current_staff on current_staff.id=current_seller.staff_member_id
    and current_staff.active and current_staff.roster_incomplete_reason is null
  left join public.teams team on team.id=o.team_id or (
    team.id=current_seller.team_id and current_staff.id is not null and team.active and team.is_sales_team
    and (
      select count(*) = 0 or (
        count(*) = 1 and bool_and(
          p.commercial_closed_at is null and (now() at time zone 'America/Argentina/Buenos_Aires')::date between p.start_date and p.end_date
        ) and (
          select count(*) = 1 from public.monthly_config active
          where active.commercial_closed_at is null and (now() at time zone 'America/Argentina/Buenos_Aires')::date between active.start_date and active.end_date
        )
      )
      from public.monthly_config p
      where o.operation_date between p.start_date and p.end_date
    )
  )
  where starts_with(o.external_id,'app_control_operaciones:id_ventas:')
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

type ActionBody = { id?: string; intent?: string; action?: string; revision?: string; fields?: unknown; confirmDelete?: boolean };

async function eraseOperation(actor: string, body: Required<Pick<ActionBody,'id'|'intent'>> & ActionBody) {
  const database = await pool.connect();
  try {
    await database.query('begin');
    await database.query(lockCalendar);
    const prior = await database.query(
      'select source_id,source_revision,operation_id,completed_at from public.cantada_erasures where intent=$1 and actor_id=$2 for update',
      [body.intent,actor]);
    const existing = prior.rows[0];
    if (existing?.completed_at) { await database.query('commit'); return; }
    const selected = await database.query(
      `select o.external_id,o.cantada_source->>'revision' as revision, ${closedPeriod('o.operation_date')} as closed ${scope}
       and actor.role='admin' and o.id=$2 for update of o for share of actor`, [actor,body.id]);
    const sale = selected.rows[0];
    if (!sale) throw new Rejected(404,'Operación fuera de tu alcance.');
    if (!existing && sale.closed) throw new Rejected(409,'La cantada pertenece a un período cerrado.');
    const sourceId = String(sale.external_id).slice(sourcePrefix.length);
    if (!uuid.test(sourceId)) throw new Rejected(409,'No se acreditó la identidad de origen.');
    const revision = existing?.source_revision ?? body.revision;
    if (!revision || (!existing && revision !== sale.revision) || (existing && existing.operation_id !== body.id)) {
      throw new Rejected(409,'La revisión cambió. Volvé a abrir la operación.');
    }
    const { rows: [dependent] } = await database.query(
      'select 1 from public.presentation_drafts where operation_id=$1 union all select 1 from public.scoring_records where operation_id=$1 limit 1', [body.id],
    );
    if (dependent) throw new Rejected(409,'La operación tiene un expediente o Scoring vinculado y no puede eliminarse.');
    const editing = await database.query(
      'select 1 from public.cantada_changes where operation_id=$1 and applied_at is null',[body.id]);
    if (editing.rowCount) throw new Rejected(409,'La operación tiene una edición pendiente.');
    if (!existing) await database.query(
      `insert into public.cantada_erasures (intent,source_id,operation_id,actor_id,source_revision)
       values ($1,$2,$3,$4,$5)`,[body.intent,sourceId,body.id,actor,revision]);
    await database.query('commit');

    await database.query('begin');
    await database.query('select pg_advisory_xact_lock(11024,10)');
    const { rows: [lockedSale] } = await database.query(
      "select o.cantada_source->>'revision' as revision from public.sales_operations o join public.profiles p on p.id=$2 and p.role='admin' where o.id=$1 for update of o for share of p",
      [body.id, actor],
    );
    if (!lockedSale || lockedSale.revision !== revision) throw new Rejected(409,'La operación cambió. Revisá la revisión y el alcance.');
    const { rows: [linked] } = await database.query(
      'select 1 from public.presentation_drafts where operation_id=$1 union all select 1 from public.scoring_records where operation_id=$1 limit 1',
      [body.id],
    );
    if (linked) throw new Rejected(409,'La operación tiene un expediente o Scoring vinculado y no puede eliminarse.');
    const response = await changeInSheet(process.env.APP_CONTROL_VENTAS_URL!,{
      action:'deleteCantada',token:process.env.NAVE_CANTADAS_DELETE_TOKEN!,idVenta:sourceId,revision,
    });
    if (response?.status !== 'success' || response.data?.idVenta !== sourceId || response.data?.removed !== true) {
      throw new Rejected(409,'No se confirmó la eliminación en ID Ventas. Reintentá el mismo intento; las ventas trasladadas necesitan revisión.');
    }

    const retained = await database.query(
      'select completed_at from public.cantada_erasures where intent=$1 and actor_id=$2 for update',[body.intent,actor]);
    if (!retained.rowCount) throw Error('erase_intent_missing');
    if (!retained.rows[0].completed_at) {
      await database.query('delete from public.cantada_changes where operation_id=$1',[body.id]);
      await database.query('delete from public.parte_diario_submissions where operation_id=$1 or sale_id=$2',[body.id,sourceId]);
      await database.query('delete from public.app_control_sale_receipts where operation_id=$1',[body.id]);
      await database.query('delete from public.source_sync_errors where source_key=$1',[sale.external_id]);
      await database.query('delete from public.cantadas_unresolved where source_key=$1',[sale.external_id]);
      await database.query('delete from public.sales_operations where id=$1 and external_id=$2',[body.id,sale.external_id]);
      await database.query(
        "insert into public.cantada_activity(event_id,actor_id,action) values($1,$2,'delete') on conflict do nothing",[body.intent,actor]);
      await database.query(
        'update public.cantada_erasures set operation_id=null,source_revision=null,completed_at=now() where intent=$1',[body.intent]);
    }
    await database.query('commit');
  } catch (error) {
    await database.query('rollback').catch(() => undefined);
    throw error;
  } finally { database.release(); }
}

function editFields(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Rejected(422, 'Revisá los campos de la operación.');
  const output: Record<string, string | number> = {};
  for (const [rawKey, field] of Object.entries(value)) {
    const key = cantadaFields.find(([key]) => key === rawKey)?.[0];
    if (!key || isCantadaReadOnly(key) || typeof field !== 'string' || field.length > 240 ||
        /^[=+@-]/.test(field.trim())) throw new Rejected(422, 'Uno de los campos no es editable o no tiene un valor válido.');
    if (key === 'date') {
      const date = parseDate(field);
      if (!date) throw new Rejected(422, 'Ingresá una fecha válida (DD/MM/AAAA).');
      output[key] = date;
    } else if (key === 'quota' || key === 'collected') {
      // The edit form sends explicit decimal input, not a formatted currency cell.
      if (!/^\d{1,12}(?:[.,]\d{1,2})?$/.test(field)) throw new Rejected(422, 'Ingresá los importes sin separadores de miles.');
      output[key] = Number(field.replace(',', '.'));
    } else {
      const trimmed = field.trim();
      if (['client','brand','seller','team'].includes(key) && !trimmed) throw new Rejected(422, 'Cliente, marca, vendedor y equipo son obligatorios.');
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
    const canEdit = role === 'admin';
    const editEnabled = process.env.NAVE_CANTADAS_EDIT_ENABLED === 'true' && !!process.env.NAVE_CANTADAS_WRITE_TOKEN &&
      !!process.env.APP_CONTROL_VENTAS_URL && !!process.env.NAVE_VENTAS_EXPORT_TOKEN;
    const deleteEnabled = process.env.NAVE_CANTADAS_DELETE_ENABLED === 'true' && !!process.env.NAVE_CANTADAS_DELETE_TOKEN && !!process.env.APP_CONTROL_VENTAS_URL;
    const annulEnabled = process.env.NAVE_CANTADAS_ANNUL_ENABLED === 'true';
    const syncEnabled = process.env.NAVE_CANTADAS_SYNC_ENABLED === 'true';
    const global = role === 'admin' || role === 'direccion';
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
      const teamId = req.query?.teamId ?? null;
      if (teamId !== null && (typeof teamId !== 'string' || !uuid.test(teamId))) {
        return res.status(400).json({ success: false, message: 'Equipo inválido.' });
      }
      const search = typeof req.query?.q === 'string' ? req.query.q.trim().slice(0, 150) : '';
      const brand = typeof req.query?.brand === 'string' ? req.query.brand.slice(0, 80) : '';
      const state = typeof req.query?.state === 'string' ? req.query.state.slice(0, 40) : '';
      const rawPage = Number(req.query?.page);
      const page = Number.isSafeInteger(rawPage) ? Math.max(0, Math.min(500, rawPage)) : 0;
      const sync = await pool.query(
        `select completed_at as "lastSync",row_count as total,cantadas_pending as pending,cantadas_excluded as excluded,
          row_count-coalesce(cantadas_pending,0)-coalesce(cantadas_excluded,0) as reconciled
          from public.source_sync_runs where cantadas_full_snapshot and run_status in ('completed','completed_with_errors')
          order by completed_at desc,id desc limit 1`);
      const last = sync.rows[0];
      const status = { lastSync: last?.lastSync ?? null, coverage: global && !teamId ? last ?? null : null, syncEnabled, canViewPending: global && !teamId, annulEnabled };
      if (req.query?.view === 'pending') {
        if (!global) return res.status(403).json({ success: false });
        if (teamId) return res.status(400).json({ success: false, message: 'Las incidencias sin equipo se consultan en Todos los equipos.' });
        const pending = await pool.query(
          `select 'pending:'||source_row::text as id,null as revision,'unresolved' as state,reason as issue,fields
           from public.cantadas_unresolved u
          where ($1='' or concat_ws(' ',fields->>'client',fields->>'subscription',search_dni) ilike '%'||$1||'%')
            and ($2='' or upper(btrim(fields->>'brand'))=$2) and ($3='' or $3='unresolved')
          order by source_row limit $4 offset $5`, [search,brand,state,size+1,page*size]);
        const brands = await pool.query<{ brand: string }>(
          "select distinct upper(btrim(fields->>'brand')) brand from public.cantadas_unresolved where nullif(btrim(fields->>'brand'),'') is not null order by 1");
        return res.status(200).json({ success: true, ...status, canEdit: false,
          rows: pending.rows.slice(0,size), more: pending.rows.length > size, brands: brands.rows.map(row => row.brand) });
      }
      const period = req.query?.period;
      if (typeof period !== 'string' || !uuid.test(period)) {
        return res.status(400).json({ success: false, message: 'Seleccioná un período comercial.' });
      }
      const { rows: [dates] } = await pool.query<{ start: string; end: string }>(
        'select start_date::text as start,end_date::text as end from public.monthly_config where id=$1', [period]);
      if (!dates) return res.status(404).json({ success: false, message: 'El período comercial ya no está disponible.' });
      // Snapshot search is server-side. DNI never leaves the API in list responses.
      const filter = `and ($2='' or o.client_name ilike '%'||$2||'%' or o.subscription_number ilike '%'||$2||'%' or
            o.client_dni ilike '%'||$2||'%' or o.cantada_source->>'dni' ilike '%'||$2||'%')
            and ($3='' or upper(btrim(o.brand))=$3)
            and ($6='' or coalesce(o.cantada_state,o.status::text)=$6)`;
      const [rows, brands] = await Promise.all([
        pool.query<{ id: string; revision: string | null; fields: CantadaValues }>(
          `select o.id,o.cantada_source->>'revision' revision,coalesce(o.cantada_source->'fields',${fallback}) as fields,
            coalesce(o.cantada_state,o.status::text) as state
           ${scope.replace('\n  where starts_with(o.external_id', "\n  left join public.parte_diario_submissions journal on journal.operation_id=o.id\n  where starts_with(o.external_id")}
           ${filter} and ($7::uuid is null or team.id=$7) and o.operation_date between $8::date and $9::date
           order by o.operation_date desc,o.id desc limit $4 offset $5`,
          [identity.id, search, brand, size + 1, page * size, state, teamId, dates.start, dates.end]),
        pool.query<{ brand: string }>(
          `select distinct upper(btrim(o.brand)) brand ${scope} and ($2::uuid is null or team.id=$2)
           and o.operation_date between $3::date and $4::date order by 1`, [identity.id, teamId, dates.start, dates.end]),
      ]);
      return res.status(200).json({ success: true, rows: rows.rows.slice(0, size), more: rows.rows.length > size,
        brands: brands.rows.map(row => row.brand), canEdit, editEnabled, deleteEnabled,...status });
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false });
    if ((req.body as { action?: string } | undefined)?.action === 'refresh') {
      const endpoint = process.env.APP_CONTROL_VENTAS_URL;
      const exportToken = process.env.NAVE_VENTAS_EXPORT_TOKEN;
      if (!syncEnabled || !endpoint || !exportToken) throw new Rejected(503, 'La sincronización global está deshabilitada.');
      try {
        await reconcileCantadas({ endpoint, exportToken });
        return res.status(200).json({ success: true, message: 'ID Ventas se sincronizó. Revisá las incidencias si las hay.' });
      } catch (error) {
        if (error instanceof Error && error.message === 'sync_busy') return res.status(202).json({ success: true, message: 'Ya hay una actualización en curso.' });
        throw new Rejected(503, 'No se pudo actualizar desde ID Ventas. Se conservaron los datos de la última sincronización.');
      }
    }
    const body = req.body as ActionBody | undefined;
    if (!body?.id || !uuid.test(body.id) || !body.intent || !uuid.test(body.intent)) throw new Rejected(400, 'Operación inválida.');
    const action = body.action;
    if (action === 'annul') {
      if (role !== 'supervisor') return res.status(403).json({ success:false });
      if (!annulEnabled) throw new Rejected(503,'La anulación aún está pendiente de habilitación.');
      const database = await pool.connect();
      try {
        await database.query('begin');
        await database.query(lockCalendar);
        const changed = await database.query(
        `with target as (select o.id ${scope}
           and actor.role='supervisor' and o.id=$2 and o.cantada_state is null and not ${closedPeriod('o.operation_date')}
           and not exists(select 1 from public.cantada_erasures e where e.operation_id=o.id)
           for update of o for share of actor),
           changed as (update public.sales_operations o set cantada_state='annulled'
                        from target where o.id=target.id returning o.id)
         insert into public.cantada_activity(event_id,actor_id,action)
         select $3,$1,'annul' from changed returning event_id`,[identity.id,body.id,body.intent]);
        if (!changed.rowCount) throw new Rejected(409,'La operación cambió de estado, pertenece a un período cerrado o está fuera de tu equipo.');
        await database.query('commit');
        return res.status(200).json({success:true});
      } finally {
        await database.query('rollback').catch(() => undefined);
        database.release();
      }
    }
    if (!canEdit) return res.status(403).json({ success: false });
    if (action !== 'edit' && action !== 'delete') throw new Rejected(400, 'Acción inválida.');
    if (action === 'edit' ? !editEnabled : !deleteEnabled) throw new Rejected(503, 'Esta acción aún requiere habilitación.');
    if (action === 'delete') {
      if (body.confirmDelete !== true) throw new Rejected(400,'Confirmá explícitamente la eliminación.');
      await eraseOperation(identity.id, { ...body,id:body.id,intent:body.intent });
      return res.status(200).json({success:true});
    }
    const fields = editFields(body.fields);
    const database = await pool.connect();
    let externalId: string;
    try {
      await database.query('begin');
      await database.query(lockCalendar);
      const operation = await database.query(
        `select o.external_id,o.cantada_source,o.status,o.team_id,o.operation_date::text as operation_date,
          ${closedPeriod('o.operation_date')} as closed
         ${scope} and actor.role='admin' and o.id=$2
         and not exists(select 1 from public.cantada_erasures e where e.operation_id=o.id)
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
        if (row.closed) throw new Rejected(409,'La cantada pertenece a un período cerrado.');
        if (fields.date) {
          const { rows: [destination] } = await database.query(`select ${closedPeriod('$1::date')} as closed,
            exists (select 1 from public.parte_diario_submissions submission
              join public.monthly_config p on p.id=submission.commercial_period_id
              where submission.operation_id=$2 and not ($1::date between p.start_date and p.end_date)) as outside_registered_period`,
            [fields.date, body.id]);
          if (destination?.closed) throw new Rejected(409,'La fecha elegida pertenece a un período cerrado.');
          if (destination?.outside_registered_period) {
            throw new Rejected(409,'La fecha debe quedar dentro del período original de la cantada.');
          }
        }
        if (action === 'edit' && (!body.revision || body.revision !== row.cantada_source?.revision)) {
          throw new Rejected(409, 'La venta cambió en ID Ventas. Actualizá la vista.');
        }
        let target: { seller_id: string; team_id: string; date: string } | undefined;
        if ('date' in fields || 'seller' in fields || 'team' in fields) {
          const date = String(fields.date ?? row.operation_date);
          const seller = fields.seller ?? row.cantada_source?.rawFields?.seller;
          const team = fields.team ?? row.cantada_source?.rawFields?.team;
          if (!seller || !team) throw new Rejected(422,'Indicá vendedor y equipo histórico.');
          const choices = await database.query<{ seller_id:string; team_id:string }>(
            `select distinct s.id as seller_id,t.id as team_id
               from public.seller_source_review_decisions d
               join public.seller_source_alias_approvals approved
                 on approved.source_key=d.source_key and approved.staff_member_id=d.staff_member_id
                 and lower(btrim(approved.source_name))=lower(btrim(d.source_name))
                 and $1::date>=approved.valid_from and (approved.valid_until is null or $1::date<=approved.valid_until)
               join public.sellers s on s.staff_member_id=d.staff_member_id
               join public.teams t on t.id=d.historical_team_id and t.is_sales_team
               join public.profiles editor on editor.id=$4
              where d.source_key='app_control_operaciones:id_ventas' and d.classification='plan'
                and $1::date between d.valid_from and d.valid_until and lower(btrim(d.source_name))=lower(btrim($2))
                and (lower(btrim(t.name))=lower(btrim($3)) or (t.id=$5 and $3=$6))
                and (editor.role::text in ('admin','direccion')
                  or (editor.role='gerente' and editor.staff_member_id=t.manager_staff_id))`,
            [date,seller,team,identity.id,row.team_id,row.cantada_source?.rawFields?.team ?? null]);
          if (choices.rows.length !== 1) throw new Rejected(409,'La corrección requiere una equivalencia histórica inequívoca dentro de tu alcance.');
          target = { ...choices.rows[0], date };
        }
        await database.query(
          `insert into public.cantada_changes(id,operation_id,actor_id,action,before_value,requested,target_seller_id,target_team_id,target_date)
           values ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9)`,
          [body.intent, body.id, identity.id, action, JSON.stringify({ source: row.cantada_source, status: row.status }),
            JSON.stringify({ revision: body.revision, fields }),target?.seller_id ?? null,target?.team_id ?? null,target?.date ?? null]);
      }
      await database.query('commit');
    } catch (error) {
      await database.query('rollback').catch(() => undefined);
      if ((error as { code?: string }).code === '23505') throw new Rejected(409, 'Ya hay una edición pendiente para esta venta.');
      throw error;
    } finally { database.release(); }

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
      `with archived as (
        update public.cantada_changes audit set applied_at=now(),after_value=sale.cantada_source
         from public.sales_operations sale join public.app_control_sale_receipts receipt on receipt.operation_id=sale.id
        where audit.id=$1 and receipt.run_id=$2 and sale.id=audit.operation_id returning audit.id,audit.actor_id)
        insert into public.cantada_activity(event_id,actor_id,action)
        select id,actor_id,'edit' from archived on conflict(event_id) do update set action=excluded.action
        returning event_id`, [body.intent, run.runId]);
    if (!audited.rowCount) throw new Rejected(502, 'La edición requiere conciliación. Reintentá el mismo cambio.');
    return res.status(200).json({ success: true });
  } catch (error) {
    if (error instanceof Rejected) return res.status(error.status).json({ success: false, message: error.message });
    return res.status(503).json({ success: false, message: 'No se pudo completar la operación. Conservá los datos del intento.' });
  }
}
