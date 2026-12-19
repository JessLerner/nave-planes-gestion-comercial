import { checkScoringSession } from './lib/scoring-auth';
import { databasePool } from './lib/database';
import { readScoringSheets } from './lib/scoring-sheets';
import { readScoringSnapshot, resolveRejections, type ScoringSnapshotStore } from './lib/scoring-snapshot';
import type { ApiRequest, ApiResponse } from './lib/http';

// This endpoint runs in the server-side API adapter. It keeps the database connection string
// on the server and deliberately omits DNI, legajo and other HR-only fields.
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
  return user.id ? { id: user.id } : null;
}

export default async function handler(req: ApiRequest, res: ApiResponse, scoringStore?: ScoringSnapshotStore) {
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, message: 'Método no permitido.' });
  }

  if (!process.env.POSTGRES_URL && !process.env.DATABASE_URL) {
    return res.status(503).json({
      success: false,
      message: 'La conexión segura a la base todavía no está configurada.',
    });
  }

  const scoringView = req.query?.view === 'scoring';
  const initial = scoringView ? await checkScoringSession(req) : undefined;
  if (initial && initial.status !== 200) return res.status(initial.status).json({ success: false });
  const identity = initial?.status === 200 ? initial : await verifySupabaseAccessToken(req);
  if (!identity) return res.status(401).json({ success: false, message: 'Sesión no válida o vencida.' });

  try {
    const profileResult = await pool.query(
      scoringView
        ? `select p.id, p.role, p.team_id, p.staff_member_id
             from public.profiles p
             join public.staff_members a on a.id = p.staff_member_id and a.active
             join public.hr_roles h on h.id = a.role_id and h.app_role_mapping::text = p.role::text
            where p.id = $1 limit 1`
        : `select id, role, team_id, staff_member_id from public.profiles where id = $1 limit 1`,
      [identity.id],
    );
    const profile = profileResult.rows[0] as { role: string; team_id: string | null; staff_member_id: string | null } | undefined;
    if (!profile) return res.status(403).json({ success: false, message: 'Tu cuenta no tiene perfil operativo asignado.' });

    const scopedTeamFilter = (profile.role === 'admin' || profile.role === 'direccion') || profile.role === 'rrhh'
      ? { sql: 'true', params: [] as unknown[] }
      : profile.role === 'supervisor'
        ? { sql: 't.id = $1', params: [profile.team_id] }
        : { sql: 't.manager_staff_id = $1', params: [profile.staff_member_id] };

    const readScopedScoring = async () => {
      if (!['admin', 'supervisor', 'gerente'].includes(profile.role)) return { rows: [], status: 'forbidden' };
      try {
        const source = await (scoringStore ? readScoringSnapshot(scoringStore) : readScoringSheets());
        if (profile.role === 'admin' || !source.rows.length) return source;
        const result = await pool.query(`
          select sr.* from jsonb_to_recordset($1::jsonb)
            as sr(id text, brand text, subscription_number text, observed_category text, period text, details jsonb)
          join lateral (
            select (array_agg(o.seller_id))[1] as seller_id
            from public.sales_operations o
            where lower(translate(trim(o.brand::text), 'Ëë', 'Ee')) =
                  lower(translate(sr.brand, 'Ëë', 'Ee'))
              and o.subscription_number = sr.subscription_number
            having count(*) = 1
          ) matched on true
          join public.sellers s on s.id = matched.seller_id and s.active
          join public.staff_members seller on seller.id = s.staff_member_id and seller.active
          join public.teams t on t.id = s.team_id and t.active and t.is_sales_team
          join public.staff_members supervisor on supervisor.id = t.supervisor_staff_id and supervisor.active
          join public.staff_members actor on actor.id = $2 and actor.active
          join public.hr_roles role on role.id = actor.role_id and role.app_role_mapping::text = $3
          where ($3 = 'supervisor' and t.supervisor_staff_id = actor.id)
             or ($3 = 'gerente' and t.manager_staff_id = actor.id)
        `, [JSON.stringify(source.rows), profile.staff_member_id, profile.role]);
        return { ...source, rows: result.rows };
      } catch {
        return { rows: [], status: 'unavailable' };
      }
    };
    if (scoringView) {
      const scoring = await readScopedScoring();
      if (scoring.rows.length) {
        const final = await checkScoringSession(req);
        if (final.status !== 200) return res.status(final.status).json({ success: false });
        if (final.id !== identity.id) return res.status(401).json({ success: false });
      }
      return res.status(200).json({ success: true, data: {
        scoring_rows: 'catalog' in scoring && scoring.catalog
          ? scoring.rows.map((row: { details?: Record<string, string> }) => ({
              ...row, rejections: resolveRejections(row.details, scoring.catalog),
            }))
          : scoring.rows,
        scoring_status: scoring.status,
        scoring_refreshed_at: 'refreshed_at' in scoring ? scoring.refreshed_at : undefined,
      } });
    }

    const [teamsResult, sellersResult, operationsResult, leadsResult, monthlyConfigResult, priceListsResult, advancesResult] = await Promise.all([
      pool.query(`
        select
          t.id,
          t.name,
          t.branch,
          t.target_override,
          t.commercial_structure,
          t.supervisor_staff_id,
          t.manager_staff_id,
          supervisor.full_name as supervisor_name,
          manager.full_name as manager_name
        from public.staff_members supervisor
        join public.hr_roles supervisor_role on supervisor_role.id = supervisor.role_id
        join public.teams t on t.supervisor_staff_id = supervisor.id
        left join public.staff_members manager on manager.id = t.manager_staff_id
        where ${scopedTeamFilter.sql}
          and t.active = true
          and t.is_sales_team = true
          and supervisor.active = true
          and supervisor_role.app_role_mapping = 'supervisor'::public.app_role
        order by t.name
      `, scopedTeamFilter.params),
      pool.query(`
        select id, full_name, team_id, staff_member_id, active, hire_date,
               termination_date, individual_target, employment_type
        from public.sellers s
        where active = true and s.team_id in (select t.id from public.teams t where ${scopedTeamFilter.sql})
        order by full_name
      `, scopedTeamFilter.params),
      pool.query(`
        select id, operation_date, subscription_number, brand, model, plan_type,
               cuota_1_value, total_collected, factory_account, used_car_flag, used_car_details,
               seller_id, team_id, lead_source, status, scoring_status, scoring_notes,
               audited_at
        from public.sales_operations o
        where o.team_id in (select t.id from public.teams t where ${scopedTeamFilter.sql})
        order by operation_date desc
      `, scopedTeamFilter.params),
      pool.query(`
        select id, entry_date, seller_id, team_id, assigned_leads, contacted_leads,
               closed_leads, lost_leads, lead_source, loss_reasons
        from public.leads_distribution ld
        where ld.team_id in (select t.id from public.teams t where ${scopedTeamFilter.sql})
        order by entry_date desc
      `, scopedTeamFilter.params),
      pool.query(`
        select id, start_date::text, end_date::text, min_sales_for_advance, max_advance_amount, advance_deadline::text,
               default_team_target_per_seller
        from public.monthly_config
        where (now() at time zone 'America/Argentina/Buenos_Aires')::date between start_date and end_date
        order by start_date desc limit 1
      `),
      pool.query(`
        select id, brand, model, coalesce(version, '') as version, coalesce(plan_type, '') as plan_type,
               cuota_1_value, factory_quota_value, car_value, bonus_discount, effective_date as updated_at
        from public.price_lists order by effective_date desc, brand, model
      `),
      pool.query(`
        select advance.id, advance.seller_id, advance.request_date, advance.amount, advance.status,
               advance.seller_sales_count_at_date, config.min_sales_for_advance, advance.reason,
               advance.review_notes as rejection_reason, advance.reviewed_at, advance.reviewed_by
        from public.wage_advances advance
        join public.monthly_config config on config.id = advance.monthly_config_id
        join public.sellers seller on seller.id = advance.seller_id
        where seller.team_id in (select t.id from public.teams t where ${scopedTeamFilter.sql})
        order by advance.request_date desc, advance.created_at desc
      `, scopedTeamFilter.params),
    ]);

    return res.status(200).json({
      success: true,
      source: 'supabase',
      data: {
        teams: teamsResult.rows,
        sellers: sellersResult.rows,
        operations: operationsResult.rows,
        lead_distributions: leadsResult.rows,
        monthly_config: monthlyConfigResult.rows[0] || null,
        price_lists: priceListsResult.rows,
        wage_advances: advancesResult.rows,
      },
    });
  } catch (error) {
    console.error('Unable to read operational data', error);
    return res.status(500).json({
      success: false,
      message: 'No se pudo consultar la base operativa.',
    });
  }
}
