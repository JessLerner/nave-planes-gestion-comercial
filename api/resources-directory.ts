import { databasePool } from './lib/database';

type Req = { method?: string; headers?: Record<string, string | string[] | undefined>; query?: Record<string, string | string[] | undefined> };
type Res = { status: (code: number) => Res; json: (body: unknown) => Res };
const raw = process.env.POSTGRES_URL || process.env.DATABASE_URL || '';
const pool = databasePool(raw);

async function userId(req: Req) {
  const value = req.headers?.authorization; const authorization = Array.isArray(value) ? value[0] : value;
  if (!authorization?.startsWith('Bearer ') || !process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) return null;
  const response = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, { headers: { Authorization: authorization, apikey: process.env.SUPABASE_ANON_KEY } });
  return response.ok ? ((await response.json() as { id?: string }).id || null) : null;
}
const text = (value: string | string[] | undefined) => typeof value === 'string' ? value.trim() : '';

export default async function handler(req: Req, res: Res) {
  if (req.method !== 'GET') return res.status(405).json({ success: false, message: 'Método no permitido.' });
  const id = await userId(req); if (!id) return res.status(401).json({ success: false, message: 'Sesión no válida.' });
  const db = await pool.connect();
  try {
    // A single snapshot covers authorization, count, page and all five selectors.
    await db.query('begin isolation level repeatable read read only');
    return await directory(db, id, req, res);
  } finally {
    try { await db.query('rollback'); } finally { db.release(); }
  }
}

async function directory(db: import('pg').PoolClient, id: string, req: Req, res: Res) {
  const profile = await db.query(`select p.role, p.staff_member_id, exists(select 1 from public.profile_access_permissions permission where permission.profile_id=p.id and permission.capability in ('view_legajos','manage_legajos')) as can_view_legajos from public.profiles p where p.id=$1 and now() is not null`, [id]);
  const viewer = profile.rows[0] as { role?: string; staff_member_id?: string | null; can_view_legajos?: boolean } | undefined;
  // Working in the Administración area, or holding a title such as Director,
  // is not an authorization. Only the global profiles and an explicit grant
  // can read the complete personnel directory.
  const globalAccess = (viewer?.role === 'admin' || viewer?.role === 'direccion') || viewer?.role === 'rrhh' || viewer?.can_view_legajos === true;
  if (!viewer || (!globalAccess && !['gerente', 'supervisor'].includes(viewer.role || '')) || (!globalAccess && !viewer.staff_member_id)) return res.status(403).json({ success: false, message: 'No tenés acceso a Legajos.' });
  const view = text(req.query?.view);
  if (view === 'turnover') {
    try {
      const scope = viewer.role === 'supervisor' ? 'and supervisor.id=$1' : viewer.role === 'gerente' ? 'and supervisor.effective_manager_staff_id=$1' : '';
      const params = scope ? [viewer.staff_member_id] : [];
      const result = await db.query(`
        select supervisor.id as supervisor_id, supervisor.full_name as supervisor_name,
               coalesce(team.name, supervisor.full_name) as team_name,
               coalesce(roster.active,0)::int as active, coalesce(exits.terminated,0)::int as terminated
        from public.staff_members supervisor
        join public.hr_roles supervisor_role on supervisor_role.id=supervisor.role_id
        left join public.teams team on team.supervisor_staff_id=supervisor.id and team.is_sales_team=true
        left join lateral (select count(*) as active from public.staff_members member join public.hr_roles member_role on member_role.id=member.role_id where member.responsible_staff_id=supervisor.id and member.active and member.roster_incomplete_reason is null and member_role.creates_seller_record) roster on true
        left join lateral (select count(*) as terminated from public.staff_status_events event where event.supervisor_staff_id=supervisor.id and event.event_type='termination' and event.occurred_at >= date_trunc('month', current_date)) exits on true
        where supervisor.active=true and supervisor.roster_incomplete_reason is null and supervisor_role.app_role_mapping='supervisor'::public.app_role ${scope}
        order by supervisor.full_name`, params);
      const rows = result.rows.map((row) => { const active = Number(row.active || 0); const terminated = Number(row.terminated || 0); return { ...row, active, terminated, retentionRate: active + terminated ? Math.round((active / (active + terminated)) * 100) : 100 }; });
      return res.status(200).json({ success: true, data: rows });
    } catch { return res.status(500).json({ success: false, message: 'No se pudieron cargar las métricas de rotación.' }); }
  }
  if (view === 'history') {
    try {
      const scope = viewer.role === 'supervisor' ? 'and exists (select 1 from public.staff_status_events event where event.staff_member_id=staff.id and event.supervisor_staff_id=$1)' : viewer.role === 'gerente' ? 'and exists (select 1 from public.staff_status_events event where event.staff_member_id=staff.id and event.manager_staff_id=$1)' : '';
      const rows = await db.query(`select staff.id,staff.full_name,staff.dni,staff.legajo,role.name as role_name,responsible.full_name as supervisor_name,manager.full_name as manager_name,staff.deactivated_at,staff.deactivation_type,staff.deactivation_reason from public.staff_members staff left join public.hr_roles role on role.id=staff.role_id left join public.staff_members responsible on responsible.id=staff.responsible_staff_id left join public.staff_members manager on manager.id=staff.effective_manager_staff_id where staff.active=false ${scope} order by staff.deactivated_at desc nulls last,staff.full_name`, scope ? [viewer.staff_member_id] : []);
      return res.status(200).json({ success: true, data: rows.rows });
    } catch { return res.status(500).json({ success: false, message: 'No se pudieron cargar los históricos.' }); }
  }
  if (view === 'active-picker') {
    // Only return the fields used by the two departure selectors, in the same viewer scope.
    const scope = globalAccess ? '' : viewer.role === 'gerente'
      ? 'and (staff.id=$1 or staff.effective_manager_staff_id=$1)'
      : 'and (staff.id=$1 or staff.responsible_staff_id=$1)';
    const result = await db.query(`select staff.id, staff.full_name, responsible.full_name as responsible_name,
        manager.full_name as effective_manager_name
      from public.staff_members staff
      left join public.staff_members responsible on responsible.id=staff.responsible_staff_id
      left join public.staff_members manager on manager.id=staff.effective_manager_staff_id
      where staff.active and staff.roster_incomplete_reason is null and now() is not null ${scope}
      order by staff.full_name, staff.id`, globalAccess ? [] : [viewer.staff_member_id]);
    return res.status(200).json({ success: true, data: { rows: result.rows } });
  }
  const q = text(req.query?.q); const area = text(req.query?.area); const team = text(req.query?.team); const status = text(req.query?.status) || 'active'; const administrativeStatus = text(req.query?.administrative_status);
  const page = Math.max(1, Number(text(req.query?.page)) || 1); const size = Math.min(100, Math.max(20, Number(text(req.query?.size)) || 50));
  const where: string[] = ['now() is not null']; const values: unknown[] = []; const add = (sql: string, value?: unknown) => { if (value !== undefined) values.push(value); where.push(sql.replace('?', `$${values.length}`)); };
  if (!globalAccess) {
    values.push(viewer!.staff_member_id);
    where.push(viewer!.role === 'gerente'
      ? '(staff.id=$1 or staff.effective_manager_staff_id=$1)'
      : '(staff.id=$1 or staff.responsible_staff_id=$1)');
  }
  if (!globalAccess && status === 'incomplete') return res.status(403).json({success:false,message:'Sin permiso para revisar Legajos incompletos.'});
  if (!globalAccess || status === 'active') where.push('staff.roster_incomplete_reason is null');
  if (status === 'active') where.push('staff.active=true');
  else if (status === 'inactive') where.push('staff.active=false');
  else if (status === 'incomplete') where.push('staff.active=true and staff.roster_incomplete_reason is not null');
  if (administrativeStatus === 'coaching' || administrativeStatus === 'alta_definitiva') add('staff.administrative_status=?::public.administrative_status', administrativeStatus);
  if (administrativeStatus === 'pending_classification') where.push('staff.administrative_status is null');
  if (q) {
    values.push(q); const index = values.length;
    const normalizedName = `translate(lower(staff.full_name), 'áéíóúüñ', 'aeiouun')`;
    const normalizedQuery = `translate(lower($${index}), 'áéíóúüñ', 'aeiouun')`;
    where.push(`(${normalizedName} like '%' || ${normalizedQuery} || '%' or coalesce(staff.dni::text,'') like '%' || $${index} || '%' or coalesce(staff.legajo,'') like '%' || $${index} || '%')`);
  }
  if (area) add('staff.area_id=?', area);
  if (team) {
    values.push(team); const index = values.length;
    // A team is defined by its supervisor. Its members report directly to
    // that supervisor, so filtering by the supervisor's own team row would
    // otherwise return only the supervisor and omit every subordinate.
    where.push(`(team.id=$${index} or staff.id=(select supervisor_staff_id from public.teams where id=$${index}))`);
  }
  const clause = where.length ? `where ${where.join(' and ')}` : '';
  try {
    const count = await db.query(`select count(*)::int as total from public.staff_members staff left join public.teams team on team.supervisor_staff_id=staff.responsible_staff_id ${clause}`, values);
    values.push(size, (page - 1) * size);
    const rows = await db.query(`select staff.id, staff.full_name, staff.dni, staff.legajo, staff.employment_type, staff.role_id, staff.responsible_staff_id, staff.effective_manager_staff_id, staff.effective_manager_source, staff.administrative_status, staff.roster_incomplete_reason, staff.roster_sells_in_own_team, staff.is_coaching, staff.is_freelance, staff.active, staff.area_id, area.name as area_name, role.name as role_name, responsible.full_name as responsible_name, manager.full_name as effective_manager_name, team.id as team_id, team.name as team_name from public.staff_members staff left join public.hr_areas area on area.id=staff.area_id left join public.hr_roles role on role.id=staff.role_id left join public.staff_members responsible on responsible.id=staff.responsible_staff_id left join public.staff_members manager on manager.id=staff.effective_manager_staff_id left join public.teams team on team.supervisor_staff_id=staff.responsible_staff_id ${clause} order by staff.full_name limit $${values.length-1} offset $${values.length}`, values);
    const responsibleScope = globalAccess ? '' : viewer.role === 'gerente'
      ? 'and (staff.id=$1 or staff.effective_manager_staff_id=$1)'
      : 'and staff.id=$1';
    const responsibleParams = globalAccess ? [] : [viewer.staff_member_id];
    // One round trip on the same client avoids concurrent pg queries on a single connection.
    const selectors = await db.query(`select
      array_to_json(array(select row_to_json(item) from (
        select id,name from public.hr_areas where active=true order by sort_order,name
      ) item)) as areas,
      array_to_json(array(select row_to_json(item) from (
        select t.id,t.name,t.supervisor_staff_id from public.teams t join public.staff_members staff on staff.id=t.supervisor_staff_id join public.hr_roles role on role.id=staff.role_id where now() is not null and t.active=true and t.is_sales_team=true and staff.active=true and role.app_role_mapping='supervisor'::public.app_role ${responsibleScope} order by t.name
      ) item)) as teams,
      array_to_json(array(select row_to_json(item) from (
        select id,name,area_id,creates_seller_record,app_role_mapping from public.hr_roles where active=true order by sort_order,name
      ) item)) as roles,
      array_to_json(array(select row_to_json(item) from (
        select staff.id,staff.full_name,staff.area_id,role.app_role_mapping from public.staff_members staff join public.hr_roles role on role.id=staff.role_id where now() is not null and staff.active=true and staff.roster_incomplete_reason is null and not role.creates_seller_record ${responsibleScope} order by staff.full_name
      ) item)) as responsibles,
      array_to_json(array(select row_to_json(item) from (
        select staff.id,staff.full_name from public.staff_members staff join public.hr_roles role on role.id=staff.role_id where now() is not null and staff.active=true and staff.roster_incomplete_reason is null and role.app_role_mapping in ('gerente'::public.app_role,'admin'::public.app_role,'direccion'::public.app_role) ${globalAccess ? '' : 'and staff.id=$1'} order by staff.full_name
      ) item)) as managers`, responsibleParams);
    return res.status(200).json({ success: true, data: { rows: rows.rows, total: count.rows[0]?.total || 0, page, size, ...selectors.rows[0] } });
  } catch { return res.status(500).json({ success: false, message: 'No se pudo cargar la nómina.' }); }
}
