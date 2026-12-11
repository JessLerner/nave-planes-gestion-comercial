import { databasePool } from './lib/database';
import { foxHistoryScope } from './lib/fox-monthly';
import type { ApiRequest, ApiResponse } from './lib/http';

const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({success:false,message:'Método no permitido.'});
  if (!(process.env.POSTGRES_URL || process.env.DATABASE_URL)) return res.status(503).json({success:false,message:'La base operativa no está configurada.'});
  const header = req.headers?.authorization;
  const authorization = Array.isArray(header) ? header[0] : header;
  if (!authorization?.startsWith('Bearer ') || !process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) return res.status(401).json({success:false,message:'Sesión no válida o vencida.'});
  try {
    const auth = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`,{headers:{Authorization:authorization,apikey:process.env.SUPABASE_ANON_KEY}});
    const user = auth.ok ? await auth.json() as {id?:string} : null;
    if (!user?.id) return res.status(401).json({success:false,message:'Sesión no válida o vencida.'});
    const profile = (await pool.query(`select role,staff_member_id from public.profiles where id=$1 limit 1`,[user.id])).rows[0];
    const scope = profile && foxHistoryScope(profile);
    if (!scope) return res.status(403).json({success:false,message:'Sin permiso para consultar el historial Fox.'});
    const table = await pool.query(`select to_regclass('public.fox_monthly_runs') as table_name`);
    if (!table.rows[0]?.table_name) return res.status(200).json({success:true,ready:false,months:[],message:'El historial mensual todavía no está disponible.'});
    const teamId = typeof req.query?.teamId === 'string' ? req.query.teamId : 'all';
    if (teamId !== 'all' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(teamId)) return res.status(400).json({success:false,message:'El equipo indicado no es válido.'});
    const params = teamId !== 'all' ? [...scope.params,teamId] : scope.params;
    const teamFilter = teamId !== 'all' ? ` and h.team_id = $${params.length}::uuid` : '';
    const db = await pool.connect();
    try {
    await db.query('begin transaction isolation level repeatable read read only');
    const result = await db.query(`
      select to_char(r.month_start,'YYYY-MM') as month, r.period_start::text, r.period_end::text, r.extracted_at, r.imported_at,
        sum(h.total_leads)::int as total_leads, sum(h.sin_gestion)::int as sin_gestion,
        sum(h.con_gestion)::int as con_gestion, sum(h.abiertos)::int as abiertos,
        sum(h.cerrados)::int as cerrados, sum(h.vendidos)::int as vendidos
      from public.fox_monthly_runs r join public.fox_monthly_scopes h on h.month_start=r.month_start
      where ${scope.sql}${teamFilter}
        and r.month_start < date_trunc('month',now() at time zone 'America/Argentina/Buenos_Aires')::date
      group by r.month_start,r.period_start,r.period_end,r.extracted_at,r.imported_at
      order by r.month_start desc
    `,params);
    const sellers = await db.query(`
      select to_char(r.month_start,'YYYY-MM') as month, h.seller_id, h.team_id,
        coalesce(v.full_name,'Sin vendedor asociado') as seller_name,
        sum(h.total_leads)::int as total_leads, sum(h.sin_gestion)::int as sin_gestion,
        sum(h.con_gestion)::int as con_gestion, sum(h.abiertos)::int as abiertos,
        sum(h.cerrados)::int as cerrados, sum(h.vendidos)::int as vendidos
      from public.fox_monthly_runs r join public.fox_monthly_scopes h on h.month_start=r.month_start
      left join public.sellers v on v.id=h.seller_id
      where ${scope.sql}${teamFilter}
        and r.month_start < date_trunc('month',now() at time zone 'America/Argentina/Buenos_Aires')::date
      group by r.month_start,h.seller_id,h.team_id,v.full_name order by r.month_start desc,v.full_name
    `,params);
    const teams = await db.query(`
      select to_char(r.month_start,'YYYY-MM') as month, h.team_id, h.supervisor_staff_id, h.manager_staff_id,
        coalesce(t.name,'Sin equipo') as team_name,
        supervisor.full_name as supervisor_name, manager.full_name as manager_name,
        sum(h.total_leads)::int as total_leads, sum(h.sin_gestion)::int as sin_gestion,
        sum(h.con_gestion)::int as con_gestion, sum(h.abiertos)::int as abiertos,
        sum(h.cerrados)::int as cerrados, sum(h.vendidos)::int as vendidos
      from public.fox_monthly_runs r join public.fox_monthly_scopes h on h.month_start=r.month_start
      left join public.teams t on t.id=h.team_id
      left join public.staff_members supervisor on supervisor.id=h.supervisor_staff_id
      left join public.staff_members manager on manager.id=h.manager_staff_id
      where ${scope.sql}${teamFilter}
        and r.month_start < date_trunc('month',now() at time zone 'America/Argentina/Buenos_Aires')::date
      group by r.month_start,h.team_id,t.name,h.supervisor_staff_id,supervisor.full_name,h.manager_staff_id,manager.full_name
      order by r.month_start desc,t.name
    `,params);
    await db.query('commit');
    return res.status(200).json({success:true,ready:result.rows.length>0,months:result.rows,bySeller:sellers.rows,byTeam:teams.rows});
    } catch (error) {
      await db.query('rollback');
      throw error;
    } finally { db.release(); }
  } catch {
    return res.status(500).json({success:false,message:'No se pudo consultar el historial mensual de Fox.'});
  }
}
