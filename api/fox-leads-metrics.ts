import { databasePool } from './lib/database';
import type { ApiRequest, ApiResponse } from './lib/http';

const rawConnectionString = process.env.POSTGRES_URL || process.env.DATABASE_URL || '';
const pool = databasePool(rawConnectionString);

async function verifySupabaseAccessToken(req: ApiRequest) {
  const header = req.headers?.authorization;
  const authorization = Array.isArray(header) ? header[0] : header;
  if (!authorization?.startsWith('Bearer ')) return null;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  const response = await fetch(`${url}/auth/v1/user`, { headers: { Authorization: authorization, apikey: key } });
  if (!response.ok) return null;
  const user = await response.json() as { id?: string };
  return user.id ?? null;
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'GET') return res.status(405).json({ success: false, message: 'Método no permitido.' });
  if (!rawConnectionString) return res.status(503).json({ success: false, message: 'La base operativa no está configurada.' });
  const userId = await verifySupabaseAccessToken(req);
  if (!userId) return res.status(401).json({ success: false, message: 'Sesión no válida o vencida.' });

  try {
    const profileResult = await pool.query(`select role, team_id, staff_member_id from public.profiles where id = $1 limit 1`, [userId]);
    const profile = profileResult.rows[0] as { role: string; team_id: string | null; staff_member_id: string | null } | undefined;
    if (!profile) return res.status(403).json({ success: false, message: 'Tu cuenta no tiene perfil operativo asignado.' });
    if (!['admin', 'direccion', 'rrhh', 'gerente', 'supervisor'].includes(profile.role)) return res.status(403).json({ success: false, message: 'Sin permiso para consultar métricas Fox.' });
    const exists = await pool.query(`select to_regclass('public.fox_lead_daily_snapshots') as table_name`);
    if (!exists.rows[0]?.table_name) return res.status(200).json({ success: true, ready: false, message: 'La estructura de Fox todavía no fue aplicada.' });

    const scope = (profile.role === 'admin' || profile.role === 'direccion') || profile.role === 'rrhh'
      ? { sql: 'true', params: [] as unknown[] }
      : profile.role === 'supervisor'
        ? { sql: 's.team_id = $1', params: [profile.team_id] }
        : { sql: 'exists (select 1 from public.teams t where t.id = s.team_id and t.manager_staff_id = $1)', params: [profile.staff_member_id] };
    const requestedTeam = typeof req.query?.teamId === 'string' ? req.query.teamId : 'all';
    const metricParams = requestedTeam !== 'all' ? [...scope.params, requestedTeam] : scope.params;
    const requestedTeamFilter = requestedTeam !== 'all' ? ` and s.team_id = $${metricParams.length}` : '';
    const normalizedStatus = "lower(translate(trim(coalesce(s.lead_status, '')), 'áéíóúü', 'aeiouu'))";
    const latest = `select id from public.fox_import_runs where status = 'completed' and stored_rows > 0 and summary->>'via' = 'full_report' order by created_at desc, id desc limit 1`;
    const base = `from public.fox_lead_daily_snapshots s cross join (${latest}) latest where s.import_run_id = latest.id and ${scope.sql}${requestedTeamFilter}`;
    const sellerBase = `from public.fox_lead_daily_snapshots s left join public.sellers v on v.id = s.seller_id
      left join public.fox_user_mappings mapping on mapping.fox_user_key=s.fox_user_key and mapping.seller_id is null
      left join public.staff_members staff on staff.id=mapping.staff_member_id
      cross join (${latest}) latest where s.import_run_id = latest.id and ${scope.sql}${requestedTeamFilter}`;

    // Read the cut and all of its metrics in the same PostgreSQL snapshot.
    // Hyperdrive does not serve cached results inside this transaction.
    const db = await pool.connect();
    const [summaryResult, lastSuccessfulRun, sellerResult, reasonResult] = await (async () => {
      try {
        await db.query('begin isolation level repeatable read read only');
        const metrics = await Promise.all([
          db.query(`
            select max(s.snapshot_date) as snapshot_date,
              count(*)::int as total_leads,
              count(*) filter (where ${normalizedStatus} = 'sin gestion')::int as sin_gestion,
              count(*) filter (where ${normalizedStatus} <> 'sin gestion')::int as con_gestion,
              count(*) filter (where ${normalizedStatus} = 'cerrado')::int as cerrados,
              count(*) filter (where ${normalizedStatus} <> 'cerrado')::int as abiertos,
              count(*) filter (where s.sold is true)::int as vendidos
            ${base}
          `, metricParams),
          db.query(`
            select snapshot_date, period_start, period_end, created_at, summary->>'extractedAt' as extracted_at
            from public.fox_import_runs
            where status = 'completed' and stored_rows > 0 and summary->>'via' = 'full_report'
            order by created_at desc, id desc
            limit 1
          `),
          db.query(`
            select case when staff.id is null then s.seller_id end as seller_id, s.team_id,
              case when staff.id is not null then staff.full_name
                when v.full_name = 'RECURSOS CON BAJA — histórico Fox'
                then coalesce(s.fox_user_name, 'Usuario Fox') || ' — RECURSO CON BAJA'
                else coalesce(v.full_name, s.fox_user_name, 'Sin asignar') end as seller_name,
              count(*)::int as total_leads,
              count(*) filter (where ${normalizedStatus} = 'sin gestion')::int as sin_gestion,
              count(*) filter (where ${normalizedStatus} <> 'sin gestion')::int as con_gestion,
              count(*) filter (where ${normalizedStatus} = 'cerrado')::int as cerrados,
              count(*) filter (where ${normalizedStatus} <> 'cerrado')::int as abiertos,
              count(*) filter (where s.sold is true)::int as vendidos
            ${sellerBase}
            group by 1, 2, 3
            order by total_leads desc, seller_name
          `, metricParams),
          db.query(`
            select s.close_reason as reason, count(*)::int as total
            ${base} and ${normalizedStatus} = 'cerrado' and s.close_reason is not null
            group by s.close_reason order by total desc, reason asc limit 12
          `, metricParams),
        ]);
        await db.query('commit');
        return metrics;
      } catch (error) {
        await db.query('rollback');
        throw error;
      } finally {
        db.release();
      }
    })();

    return res.status(200).json({
      success: true,
      ready: Boolean(summaryResult.rows[0]?.snapshot_date),
      summary: summaryResult.rows[0] || null,
      bySeller: sellerResult.rows,
      closeReasons: reasonResult.rows,
      sync: lastSuccessfulRun.rows[0]
        ? { status: 'success', lastSuccessfulRun: lastSuccessfulRun.rows[0] }
        : { status: 'pending', lastSuccessfulRun: null },
    });
  } catch (error) {
    console.error('Fox lead metrics failed', error);
    return res.status(500).json({ success: false, message: 'No se pudieron consultar las métricas de Fox.' });
  }
}
