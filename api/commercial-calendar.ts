import { databasePool } from './lib/database';
import type { ApiRequest, ApiResponse } from './lib/http';
import { verifySupabaseAccessToken } from './session';
import { defaultPeriodParameters, isOperationalDate, isPeriodParameters, samePeriodParameters } from '../src/utils/operationalCalendar';

const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');
const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const dates = `id,start_date::text as start,end_date::text as end,
  operational_exclusions::text[] as exclusions, commercial_closed_at is not null as closed,
  advance_deadline::text as "advanceDeadline",
  jsonb_build_object('minSalesForAdvance', min_sales_for_advance,
    'maxAdvanceAmount', max_advance_amount::numeric(14,2)::text,
    'defaultTeamTargetPerSeller', default_team_target_per_seller) as parameters`;
const todaySql = "(statement_timestamp() at time zone 'America/Argentina/Buenos_Aires')::date";

export const calendarWriteSql = {
  lock: "select pg_advisory_xact_lock(hashtext('naveplan.commercial.calendar'))",
  actor: "select role::text from public.profiles where id=$1 for share",
  current: `select ${dates}, ${todaySql}::text as today
    from public.monthly_config where id=$1 for update`,
  overlap: `select exists(select 1 from public.monthly_config
    where id is distinct from $1::uuid and start_date <= $3::date and end_date >= $2::date) as conflict`,
  detachedSale: `select exists(select 1 from public.parte_diario_submissions
    where commercial_period_id=$1 and (payload->>'fecha')::date not between $2::date and $3::date) as conflict`,
  pendingChanges: `select exists(
    select 1 from public.cantada_changes c
    join public.sales_operations o on o.id=c.operation_id
    where c.applied_at is null and
      (o.operation_date between $1::date and $2::date or c.target_date between $1::date and $2::date)
    union all
    select 1 from public.cantada_erasures e
    join public.sales_operations o on o.id=e.operation_id
    where e.completed_at is null and o.operation_date between $1::date and $2::date
  ) as conflict`,
  today: `select ${todaySql}::text as today`,
  create: `insert into public.monthly_config
    (start_date,end_date,min_sales_for_advance,max_advance_amount,advance_deadline,default_team_target_per_seller)
    select $2,$3,coalesce($5::integer,template.min_sales_for_advance,$8::integer),
      coalesce($6::numeric,template.max_advance_amount,$9::numeric),$4,
      coalesce($7::integer,template.default_team_target_per_seller,$10::integer)
    from (select $1::uuid as id) choice left join public.monthly_config template using (id)
    where choice.id is null or template.id is not null
    returning ${dates}`,
  update: `update public.monthly_config set start_date=$2, end_date=$3,
    advance_deadline=coalesce($4::date, advance_deadline),
    min_sales_for_advance=coalesce($5::integer,min_sales_for_advance),
    max_advance_amount=coalesce($6::numeric,max_advance_amount),
    default_team_target_per_seller=coalesce($7::integer,default_team_target_per_seller)
    where id=$1
    returning ${dates}`,
  close: `update public.monthly_config set end_date=${todaySql}, commercial_closed_at=statement_timestamp()
    where id=$1 and ${todaySql}=$2::date and ${todaySql} between start_date and end_date and commercial_closed_at is null
    returning ${dates}`,
};

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ message: 'Método no permitido.' });
  try {
    const identity = await verifySupabaseAccessToken(req);
    if (!identity) return res.status(401).json({ message: 'Sesión no válida.' });
    if (req.method === 'GET') {
      const result = await pool.query(`
        select coalesce((select jsonb_agg(case when actor.role::text in ('admin','direccion')
          then to_jsonb(period) else to_jsonb(period)-'parameters' end order by period.start desc,period."end" desc,period.id) from (
          select ${dates} from public.monthly_config
        ) period), '[]') as periods
        from public.profiles actor where actor.id=$1 and actor.role::text in ('admin','direccion','gerente','supervisor','rrhh')
      `, [identity.id]);
      if (!result.rows[0]) return res.status(403).json({ message: 'Sin acceso al calendario.' });
      return res.status(200).json(result.rows[0]);
    }

    const body = req.body as Record<string, unknown> | undefined;
    if (!body || (body.action !== undefined && body.action !== 'close')) {
      return res.status(400).json({ message: 'Acción inválida.' });
    }
    const closing = body.action === 'close';
    if (!closing && (!isOperationalDate(body.start) || !isOperationalDate(body.end) || body.start > body.end)) {
      return res.status(400).json({ message: 'Revisá las fechas del período.' });
    }
    const exclusions = body.exclusions;
    if (exclusions !== undefined && (!Array.isArray(exclusions) || exclusions.some(value =>
      !isOperationalDate(value) || value < String(body.start) || value > String(body.end)))) {
      return res.status(400).json({ message: 'Las exclusiones deben estar dentro del período.' });
    }
    const previousExclusions = body.previousExclusions;
    if (previousExclusions !== undefined && (!Array.isArray(previousExclusions) || previousExclusions.some(value => !isOperationalDate(value)))) {
      return res.status(400).json({ message: 'Las exclusiones anteriores son inválidas.' });
    }
    const creating = !closing && body.id === undefined;
    const templateId = body.templateId ?? null;
    const parameters = isPeriodParameters(body.parameters) ? body.parameters : undefined;
    const previousParameters = isPeriodParameters(body.previousParameters) ? body.previousParameters : undefined;
    if (!closing && body.parameters !== undefined && (!parameters || (!creating && !previousParameters))) {
      return res.status(400).json({ message: 'Revisá los tres parámetros del período y su versión anterior.' });
    }
    if (creating ? (templateId !== null && !uuid(templateId)) || !isOperationalDate(body.advanceDeadline)
      : !uuid(body.id) || !isOperationalDate(body.previousStart) || !isOperationalDate(body.previousEnd)
        || (closing && !isOperationalDate(body.closeDate))
        || (!closing && body.advanceDeadline !== undefined &&
          (!isOperationalDate(body.advanceDeadline) || !isOperationalDate(body.previousAdvanceDeadline)))) {
      return res.status(400).json({ message: creating
        ? 'Ingresá un vencimiento de adelantos válido y revisá la plantilla si elegiste una.'
        : 'Faltan las fechas vigentes para verificar el cambio.' });
    }
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(calendarWriteSql.lock);
      const { rows: [actor] } = await client.query(calendarWriteSql.actor, [identity.id]);
      if (actor?.role !== 'admin' && actor?.role !== 'direccion') {
        await client.query('rollback');
        return res.status(403).json({ message: 'Sin permiso para editar el calendario.' });
      }
      if (creating) {
        const { rows: [{ today }] } = await client.query(calendarWriteSql.today);
        if (String(body.end) < today) {
          await client.query('rollback');
          return res.status(409).json({ message: 'El período nuevo no puede estar cerrado.' });
        }
      } else {
        const { rows: [current] } = await client.query(calendarWriteSql.current, [body.id]);
        if (!current) {
          await client.query('rollback');
          return res.status(404).json({ message: 'Período inexistente.' });
        }
        if (current.closed || current.end < current.today
          || current.start !== body.previousStart || current.end !== body.previousEnd
          || (!closing && (String(body.end) < current.today ||
            (Array.isArray(previousExclusions) && previousExclusions.join(',') !== (current.exclusions ?? []).join(',')) ||
            (parameters && !samePeriodParameters(current.parameters, previousParameters)) ||
            (body.advanceDeadline !== undefined && current.advanceDeadline !== body.previousAdvanceDeadline)))) {
          await client.query('rollback');
          return res.status(409).json({ message: 'El período está cerrado o cambió. Actualizá el calendario.' });
        }
        if (closing && current.start > current.today) {
          await client.query('rollback');
          return res.status(409).json({ message: 'Sólo podés cerrar un período vigente.' });
        }
        if (closing && body.closeDate !== current.today) {
          await client.query('rollback');
          return res.status(409).json({ message: 'Cambió la fecha de cierre. Actualizá el calendario.' });
        }
        if (closing || body.start !== current.start || body.end !== current.end) {
          const earliest = !closing && String(body.start) < current.start ? body.start : current.start;
          const latest = !closing && String(body.end) > current.end ? body.end : current.end;
          const { rows: [pending] } = await client.query(calendarWriteSql.pendingChanges, [earliest, latest]);
          if (pending.conflict) {
            await client.query('rollback');
            return res.status(409).json({ message: 'Hay cambios de OP Cantadas pendientes. Completalos antes de cambiar el período.' });
          }
        }
        if (closing) {
          const { rows: [period] } = await client.query(calendarWriteSql.close, [body.id, body.closeDate]);
          if (!period) {
            await client.query('rollback');
            return res.status(409).json({ message: 'Sólo podés cerrar un período vigente.' });
          }
          await client.query('commit');
          return res.status(200).json({ period });
        }
      }
      const params = [body.id ?? null, body.start, body.end];
      const { rows: [overlap] } = await client.query(calendarWriteSql.overlap, params);
      if (overlap.conflict) {
        await client.query('rollback');
        return res.status(409).json({ message: 'Las fechas se superponen con otro período oficial.' });
      }
      if (!creating) {
        const { rows: [detached] } = await client.query(calendarWriteSql.detachedSale, params);
        if (detached.conflict) {
          await client.query('rollback');
          return res.status(409).json({ message: 'El nuevo rango deja ventas registradas fuera de su período.' });
        }
      }
      const values = [parameters?.minSalesForAdvance ?? null, parameters?.maxAdvanceAmount ?? null,
        parameters?.defaultTeamTargetPerSeller ?? null];
      const { rows: [period] } = creating
        ? await client.query(calendarWriteSql.create, [templateId, body.start, body.end, body.advanceDeadline, ...values,
            defaultPeriodParameters.minSalesForAdvance, defaultPeriodParameters.maxAdvanceAmount, defaultPeriodParameters.defaultTeamTargetPerSeller])
        : await client.query(calendarWriteSql.update, [...params, body.advanceDeadline ?? null, ...values]);
      if (!period) {
        await client.query('rollback');
        return res.status(404).json({ message: 'La plantilla ya no existe.' });
      }
      if (Array.isArray(exclusions)) {
        period.exclusions = [...new Set(exclusions)].sort();
        await client.query('update public.monthly_config set operational_exclusions=$2::date[] where id=$1',
          [period.id,period.exclusions]);
      } else if (period.exclusions?.some((date: string) => date < String(body.start) || date > String(body.end))) {
        await client.query('rollback');
        return res.status(400).json({ message: 'Revisá las exclusiones vigentes antes de cambiar el rango.' });
      }
      await client.query('commit');
      return res.status(200).json({ period });
    } catch (error) {
      await client.query('rollback');
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    if ((error as { code?: string }).code === '23P01') {
      return res.status(409).json({ message: 'Las fechas se superponen con otro período oficial.' });
    }
    return res.status(503).json({ message: 'No se pudo confirmar el calendario en Supabase.' });
  }
}
