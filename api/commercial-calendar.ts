import { databasePool } from './lib/database';
import type { ApiRequest, ApiResponse } from './lib/http';
import { verifySupabaseAccessToken } from './session';
import { isOperationalDate } from '../src/utils/operationalCalendar';

const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');
const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

export const calendarWriteSql = {
  lock: "select pg_advisory_xact_lock(hashtext('naveplan.commercial.calendar'))",
  actor: "select role::text from public.profiles where id=$1 for share",
  current: `select start_date::text as start, end_date::text as end,operational_exclusions::text[] as exclusions,
    (clock_timestamp() at time zone 'America/Argentina/Buenos_Aires')::date::text as today
    from public.monthly_config where id=$1 for update`,
  overlap: `select exists(select 1 from public.monthly_config
    where id is distinct from $1::uuid and start_date <= $3::date and end_date >= $2::date) as conflict`,
  today: "select (clock_timestamp() at time zone 'America/Argentina/Buenos_Aires')::date::text as today",
  createFirst: `insert into public.monthly_config
    (start_date,end_date,min_sales_for_advance,max_advance_amount,advance_deadline,default_team_target_per_seller)
    select $1,$2,2,0,$3,0 where not exists (select 1 from public.monthly_config)
    returning id,start_date::text as start,end_date::text as end,operational_exclusions::text[] as exclusions`,
  create: `insert into public.monthly_config
    (start_date,end_date,min_sales_for_advance,max_advance_amount,advance_deadline,default_team_target_per_seller)
    select $2,$3,min_sales_for_advance,max_advance_amount,$4,default_team_target_per_seller
    from public.monthly_config where id=$1
    returning id,start_date::text as start,end_date::text as end,operational_exclusions::text[] as exclusions`,
  update: `update public.monthly_config set start_date=$2, end_date=$3 where id=$1
    returning id,start_date::text as start,end_date::text as end,operational_exclusions::text[] as exclusions`,
};

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ message: 'Método no permitido.' });
  try {
    const identity = await verifySupabaseAccessToken(req);
    if (!identity) return res.status(401).json({ message: 'Sesión no válida.' });
    if (req.method === 'GET') {
      const result = await pool.query(`
        select id,start_date::text as start,end_date::text as end,operational_exclusions::text[] as exclusions
        from public.monthly_config
        where exists(select 1 from public.profiles where id=$1 and role::text in ('admin','direccion','gerente','supervisor','rrhh'))
        order by start_date desc,end_date desc,id`, [identity.id]);
      return res.status(200).json({ periods: result.rows });
    }

    const body = req.body as Record<string, unknown> | undefined;
    if (!body || !isOperationalDate(body.start) || !isOperationalDate(body.end) || body.start > body.end) {
      return res.status(400).json({ message: 'Revisá las fechas del período.' });
    }
    const exclusions = body.exclusions;
    if (exclusions !== undefined && (!Array.isArray(exclusions) || exclusions.some(value =>
      !isOperationalDate(value) || value < String(body.start) || value > String(body.end)))) {
      return res.status(400).json({ message: 'Las exclusiones deben estar dentro del período.' });
    }
    const creating = body.id === undefined;
    if (creating ? (body.templateId !== null && !uuid(body.templateId)) || !isOperationalDate(body.advanceDeadline)
      : !uuid(body.id) || !isOperationalDate(body.previousStart) || !isOperationalDate(body.previousEnd)) {
      return res.status(400).json({ message: creating
        ? 'Seleccioná una plantilla y un vencimiento de adelantos ya aprobado.'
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
        if (body.end < today) {
          await client.query('rollback');
          return res.status(409).json({ message: 'El período nuevo no puede estar cerrado.' });
        }
      } else {
        const { rows: [current] } = await client.query(calendarWriteSql.current, [body.id]);
        if (!current) {
          await client.query('rollback');
          return res.status(404).json({ message: 'Período inexistente.' });
        }
        if (current.end < current.today || body.end < current.today
          || current.start !== body.previousStart || current.end !== body.previousEnd) {
          await client.query('rollback');
          return res.status(409).json({ message: 'El período está cerrado o cambió. Actualizá el calendario.' });
        }
      }
      const params = [body.id ?? null, body.start, body.end];
      const { rows: [overlap] } = await client.query(calendarWriteSql.overlap, params);
      if (overlap.conflict) {
        await client.query('rollback');
        return res.status(409).json({ message: 'Las fechas se superponen con otro período oficial.' });
      }
      const { rows: [period] } = creating
        ? body.templateId === null
          ? await client.query(calendarWriteSql.createFirst, [body.start, body.end, body.advanceDeadline])
          : await client.query(calendarWriteSql.create, [body.templateId, body.start, body.end, body.advanceDeadline])
        : await client.query(calendarWriteSql.update, params);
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
  } catch {
    return res.status(503).json({ message: 'No se pudo confirmar el calendario en Supabase.' });
  }
}
