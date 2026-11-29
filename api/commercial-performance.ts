import { databasePool } from './lib/database';
import type { ApiRequest, ApiResponse } from './lib/http';
import { organizationalAccessContextSelf } from './lib/organizational-access';
import { argentinaDate, commercialMonthBounds, resolveCommercialPeriod } from '../src/utils/commercialPeriod';

const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ message: 'Método no permitido.' });
  const authorization = req.headers?.authorization;
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Sesión no válida.' });
  }
  const today = argentinaDate();
  const month = req.query?.month ?? today.slice(0, 7);
  const bounds = typeof month === 'string' ? commercialMonthBounds(month) : null;
  if (!bounds || typeof month !== 'string') return res.status(400).json({ message: 'Mes inválido.' });
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  if (!url || !key || !(process.env.POSTGRES_URL || process.env.DATABASE_URL)) {
    return res.status(503).json({ message: 'Conexión comercial no disponible.' });
  }

  try {
    const context = await organizationalAccessContextSelf(async (name, params) => {
      const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: { authorization, apikey: key, 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      return response.ok ? { data: await response.json(), error: null } : { data: null, error: response.status };
    }, { operation: 'pacing.read', asOf: today });
    if (!context.authorized || !context.actor) return res.status(403).json({ message: 'Sin acceso comercial.' });

    const configured = await pool.query<{ start: string; end: string; target: number }>(`
      select start_date::text as start, end_date::text as end, default_team_target_per_seller as target
      from public.monthly_config
      where start_date <= $2::date and end_date >= $1::date
      order by start_date desc, id
    `, [bounds.start, bounds.end]);
    const period = resolveCommercialPeriod(month, today, configured.rows);

    const result = await pool.query(`
      with scoped_teams as (
        select t.id, t.name, supervisor.full_name as supervisor,
               manager.full_name as manager, t.target_override
        from public.teams t
        join public.staff_members supervisor on supervisor.id = t.supervisor_staff_id and supervisor.active
        join public.hr_roles role on role.id = supervisor.role_id and role.app_role_mapping = 'supervisor'
        left join public.staff_members manager on manager.id = supervisor.effective_manager_staff_id
        where t.active and t.is_sales_team and t.id = any($1::uuid[])
          and ($2::text <> 'gerente' or manager.id = $3::uuid)
          and ($2::text <> 'supervisor' or supervisor.id = $3::uuid)
      ), current_sellers as (
        select s.id, s.team_id, s.full_name as name, s.individual_target
        from public.sellers s
        join public.staff_members staff on staff.id = s.staff_member_id and staff.active
        join scoped_teams t on t.id = s.team_id
        where s.active and staff.id = any($4::uuid[])
          and ($2::text <> 'gerente' or staff.effective_manager_staff_id = $3::uuid)
      ), sales as (
        select attribution.team_id, o.seller_id, o.brand, count(*)::integer as count
        from public.sales_operations o
        left join public.sellers seller on seller.id = o.seller_id and seller.active
        left join public.staff_members staff on staff.id = seller.staff_member_id and staff.active
        cross join lateral (select case when $7::boolean and staff.id is not null
          then seller.team_id else o.team_id end as team_id) attribution
        join scoped_teams t on t.id = attribution.team_id
        where o.operation_date between $5::date and $6::date and o.status <> 'caido'
          and (not $7::boolean or staff.id is null or $2::text <> 'gerente'
            or staff.effective_manager_staff_id = $3::uuid)
        group by attribution.team_id, o.seller_id, o.brand
      )
      select coalesce((select jsonb_agg(t order by t.name, t.id) from scoped_teams t), '[]') as teams,
             coalesce((select jsonb_agg(s order by s.name, s.id) from current_sellers s), '[]') as sellers,
             coalesce((select jsonb_agg(jsonb_build_object('team_id', sales.team_id,
               'seller_id', current_sellers.id, 'brand', sales.brand, 'count', sales.count))
               from sales left join current_sellers on current_sellers.id = sales.seller_id
                 and current_sellers.team_id = sales.team_id), '[]') as sales
    `, [context.scope.teamIds, context.actor.role, context.actor.staffMemberId,
      context.scope.staffIds, period.start, period.end < today ? period.end : today, period.open]);

    return res.status(200).json({ ...result.rows[0], period, today });
  } catch {
    return res.status(503).json({ message: 'No se pudo consultar el alcance y los resultados comerciales.' });
  }
}
