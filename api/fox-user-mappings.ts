import type { PoolClient } from 'pg';
import { confidentNameMatch, matchesSupervisorContext } from './lib/name-match';
import { databasePool } from './lib/database';
import type { ApiRequest, ApiResponse } from './lib/http';
const rawConnectionString = process.env.POSTGRES_URL || process.env.DATABASE_URL || '';
const pool = databasePool(rawConnectionString);

const canReviewUnscopedMappings = (role: string) => role !== 'supervisor';

async function userIdFromRequest(req: ApiRequest) {
  const header = req.headers?.authorization;
  const authorization = Array.isArray(header) ? header[0] : header;
  if (!authorization?.startsWith('Bearer ') || !process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) return null;
  const response = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, { headers: { Authorization: authorization, apikey: process.env.SUPABASE_ANON_KEY } });
  if (!response.ok) return null;
  return (await response.json() as { id?: string }).id || null;
}

async function accessProfile(db: PoolClient, userId: string) {
  const result = await db.query<{ role: 'direccion' | 'admin' | 'supervisor'; team_id: string | null }>(`select role,team_id from public.profiles where id = $1 limit 1`, [userId]);
  return result.rows[0] || null;
}

const eligibleStaff = `(staff.active or coalesce(staff.termination_date, (staff.deactivated_at at time zone 'America/Argentina/Buenos_Aires')::date) between
  ((now() at time zone 'America/Argentina/Buenos_Aires')::date - interval '3 months')::date
  and (now() at time zone 'America/Argentina/Buenos_Aires')::date)`;

class MappingConflict extends Error {
  constructor(message: string, readonly canCombine = false) { super(message); }
}

function logMappingError(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  console.error('Fox mapping failed', typeof code === 'string' && /^[A-Z0-9]{5}$/.test(code) ? code : 'unknown');
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (!rawConnectionString) return res.status(503).json({ success: false, message: 'La base operativa no está configurada.' });
  const userId = await userIdFromRequest(req);
  if (!userId) return res.status(401).json({ success: false, message: 'Sesión no válida o vencida.' });
  const db = await pool.connect();
  try {
    const profile = await accessProfile(db, userId);
    if (!profile || !['admin','direccion', 'supervisor'].includes(profile.role)) return res.status(403).json({ success: false, message: 'No tenés permisos para revisar asociaciones de Fox.' });
    // Unmapped Fox identities have no reliable team until confirmed. The
    // historical handler returned all users and staff to every supervisor.
    if (!canReviewUnscopedMappings(profile.role)) return res.status(403).json({ success: false, message: 'La revisión de asociaciones queda reservada a Administración.' });
    if (req.method === 'GET') {
      const [users, historicalMappings, resources, pendingSuggestions] = await Promise.all([
        db.query(`
          with latest as (select coalesce((select snapshot_date from public.fox_import_runs where status='completed' and summary->>'via'='full_report' order by created_at desc,id desc limit 1),(select max(snapshot_date) from public.fox_lead_daily_snapshots)) as snapshot_date)
          select s.fox_user_key, max(s.fox_user_name) as fox_user_name,
            max(s.fox_supervisor_name) as fox_supervisor_name, count(*)::int as lead_count
          from public.fox_lead_daily_snapshots s cross join latest
          where s.snapshot_date = latest.snapshot_date and s.seller_id is null and s.fox_user_key is not null
            and not exists (select 1 from public.fox_user_mappings m
              where m.fox_user_key=s.fox_user_key and m.staff_member_id is not null)
          group by s.fox_user_key order by lead_count desc, fox_user_name
        `),
        db.query(`
          with latest as (select coalesce((select snapshot_date from public.fox_import_runs where status='completed' and summary->>'via'='full_report' order by created_at desc,id desc limit 1),(select max(snapshot_date) from public.fox_lead_daily_snapshots)) as snapshot_date)
          select m.fox_user_key,
            coalesce(max(s.fox_user_name), m.fox_user_name) as fox_user_name,
            max(s.fox_supervisor_name) as fox_supervisor_name,
            count(s.fox_lead_id)::int as lead_count
          from public.fox_user_mappings m
          join public.sellers historical on historical.id=m.seller_id
          left join public.fox_lead_daily_snapshots s on s.fox_user_key=m.fox_user_key
            and s.snapshot_date=(select snapshot_date from latest)
          where historical.full_name='RECURSOS CON BAJA — histórico Fox'
          group by m.fox_user_key,m.fox_user_name
          order by lead_count desc, fox_user_name
        `),
        db.query(`
          select staff.id,staff.full_name,team.id as team_id,staff.active,responsible.full_name as responsible_name,
            not exists(select 1 from public.fox_user_mappings mapping where mapping.staff_member_id=staff.id) as available_for_review
          from public.staff_members staff
          left join public.staff_members responsible on responsible.id=staff.responsible_staff_id
          left join public.teams own_team on own_team.supervisor_staff_id=staff.id and own_team.active=true and own_team.is_sales_team=true
          left join public.teams parent_team on parent_team.supervisor_staff_id=staff.responsible_staff_id and parent_team.active=true and parent_team.is_sales_team=true
          cross join lateral (select coalesce(own_team.id,parent_team.id) as id) team
          where ${eligibleStaff} and ($1::boolean or (staff.active and team.id=$2))
          order by staff.full_name
        `, [profile.role !== 'supervisor', profile.team_id]),
        (profile.role === 'admin' || profile.role === 'direccion')
          ? db.query(`
              select suggestion.id as suggestion_id, suggestion.fox_user_key, staff.id as suggested_seller_id,
                staff.full_name as suggested_resource_name, proposer.full_name as proposed_by_name
              from public.fox_user_mapping_suggestions suggestion
              join public.staff_members staff on staff.id=suggestion.proposed_staff_member_id
              left join public.profiles proposer on proposer.id=suggestion.proposed_by
              where suggestion.status='pending'
              order by suggestion.created_at asc
            `)
          : Promise.resolve({ rows: [] }),
      ]);
      const eligibleSuggestions = resources.rows.filter(resource => resource.active && resource.available_for_review);
      const unmappedUsers = users.rows.map((user) => {
        const candidate = confidentNameMatch(user.fox_user_name, eligibleSuggestions);
        // A name alone never creates a proposal: it must also agree with the
        // supervisor extracted from Fox's Sucursal field.
        const validContext = candidate && matchesSupervisorContext(user.fox_supervisor_name, candidate.responsible_name);
        return { ...user, suggested_seller_id: validContext ? candidate.id : null };
      });
      return res.status(200).json({ success: true, canConfirm: (profile.role === 'admin' || profile.role === 'direccion'), unmappedUsers, sellers: [
        ...resources.rows.map(({id, full_name, active}) => ({id, full_name, active})),
        ...(profile.role === 'supervisor' ? [] : [{ id: '__terminated__', full_name: 'RECURSOS CON BAJA — histórico Fox' }]),
      ], reviewUsers: historicalMappings.rows, pendingSuggestions: pendingSuggestions.rows });
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Método no permitido.' });
    const body = req.body as { mappings?: unknown; suggestions?: unknown };
    const mappings = (profile.role === 'admin' || profile.role === 'direccion') ? body?.mappings : body?.suggestions;
    if (!Array.isArray(mappings) || mappings.length === 0 || mappings.length > 200) return res.status(400).json({ success: false, message: 'Las asociaciones no tienen un formato válido.' });
    let updated = 0;
    const savedKeys: string[] = [];
    const failures: Array<{ foxUserKey: string; message: string; canCombine: boolean }> = [];
    for (const item of mappings as Array<MappingInput | null>) {
      const foxUserKey = typeof item?.foxUserKey === 'string' ? item.foxUserKey.trim() : '';
      const sellerId = typeof item?.sellerId === 'string' ? item.sellerId.trim() : '';
      if (!item || !foxUserKey || !sellerId) {
        failures.push({ foxUserKey, message: 'Falta el usuario Fox o el Legajo.', canCombine: false });
        continue;
      }
      await db.query('begin');
      try {
        const rowsUpdated = await saveMapping(db, profile, userId, item, foxUserKey, sellerId);
        await db.query('commit');
        updated += rowsUpdated;
        savedKeys.push(foxUserKey);
      } catch (error) {
        await db.query('rollback');
        if (!(error instanceof MappingConflict)) logMappingError(error);
        failures.push({
          foxUserKey,
          message: error instanceof MappingConflict ? error.message : 'No se pudo guardar esta asociación.',
          canCombine: error instanceof MappingConflict && error.canCombine,
        });
      }
    }
    return res.status(200).json({ success: true, updated, savedKeys, failures, suggested: profile.role === 'supervisor' });
  } catch (error) {
    logMappingError(error);
    return res.status(500).json({ success: false, message: 'No se pudieron guardar las asociaciones.' });
  } finally {
    db.release();
  }
}

type MappingInput = { foxUserKey?: unknown; sellerId?: unknown; suggestionId?: unknown; combine?: unknown };

async function saveMapping(
  db: PoolClient,
  profile: NonNullable<Awaited<ReturnType<typeof accessProfile>>>,
  userId: string,
  item: MappingInput,
  foxUserKey: string,
  sellerId: string,
) {
  const source = await db.query<{ name: string }>(`
    select max(name) as name from (
      select fox_user_name as name from public.fox_leads where fox_user_key=$1
      union all
      select fox_user_name as name from public.fox_user_mappings where fox_user_key=$1
    ) source having count(*) > 0
  `, [foxUserKey]);
  if (!source.rows[0]) throw new MappingConflict('El usuario ya no figura en la cartera Fox.');
  if (profile.role === 'supervisor') {
    const candidate = await db.query<{ id: string }>(`
      select staff.id from public.staff_members staff
      left join public.teams own_team on own_team.supervisor_staff_id=staff.id and own_team.active=true and own_team.is_sales_team=true
      left join public.teams parent_team on parent_team.supervisor_staff_id=staff.responsible_staff_id and parent_team.active=true and parent_team.is_sales_team=true
      where staff.id=$1 and staff.active=true and coalesce(own_team.id,parent_team.id)=$2
    `, [sellerId, profile.team_id]);
    if (!candidate.rows[0]) throw new MappingConflict('Sólo podés sugerir recursos de tu equipo.');
    await db.query(`
      insert into public.fox_user_mapping_suggestions(fox_user_key,proposed_staff_member_id,proposed_by)
      values($1,$2,$3) on conflict (fox_user_key,proposed_staff_member_id,proposed_by,status) do nothing
    `, [foxUserKey, sellerId, userId]);
    return 1;
  }
  let id: string | null = null;
  let teamId: string | null = null;
  let staffId: string | null = null;
  if (sellerId === '__terminated__') {
    const retired = await db.query<{ id: string }>(`
      select id from public.sellers where full_name='RECURSOS CON BAJA — histórico Fox' and staff_member_id is null limit 1
    `);
    const bucket = retired.rows[0] || (await db.query<{ id: string }>(`
      insert into public.sellers(full_name,team_id,active,hire_date,dni,staff_member_id,legajo,employment_type)
      values('RECURSOS CON BAJA — histórico Fox',null,false,null,null,null,null,'HISTÓRICO FOX') returning id
    `)).rows[0];
    id = bucket.id;
  } else {
    const resource = await db.query<{ id: string; team_id: string | null; seller_id: string | null }>(`
      select staff.id, seller.team_id, seller.id as seller_id
      from public.staff_members staff
      left join lateral (
        select id, team_id from public.sellers where staff_member_id=staff.id
        order by active desc, id limit 1
      ) seller on true
      where staff.id=$1 and ${eligibleStaff}
      for no key update of staff
    `, [sellerId]);
    const candidate = resource.rows[0];
    if (!candidate) throw new MappingConflict('El Legajo no está activo ni registra una baja en los últimos tres meses.');
    id = candidate.seller_id;
    teamId = candidate.team_id;
    staffId = candidate.id;
    const occupied = await db.query<{ fox_user_name: string }>(`
      select fox_user_name from public.fox_user_mappings
      where staff_member_id=$1 and fox_user_key<>$2
        and not exists (
          select 1 from public.fox_user_mappings current_mapping
          where current_mapping.fox_user_key=$2 and current_mapping.staff_member_id=$1
        )
      order by fox_user_key limit 1
    `, [staffId, foxUserKey]);
    if (occupied.rows[0] && item.combine !== true) {
      throw new MappingConflict(`El Legajo ya está asociado al usuario Fox «${occupied.rows[0].fox_user_name}». Combiná los usuarios sólo si corresponden a la misma persona.`, true);
    }
  }
  const mapping = await db.query(`
    insert into public.fox_user_mappings (fox_user_key, fox_user_name, seller_id, staff_member_id, updated_at)
    values ($1, $2, $3, $4, now())
    on conflict (fox_user_key) do update set
      fox_user_name=excluded.fox_user_name, seller_id=excluded.seller_id,
      staff_member_id=excluded.staff_member_id, updated_at=now()
    where fox_user_mappings.staff_member_id is null or fox_user_mappings.staff_member_id=excluded.staff_member_id
  `, [foxUserKey, source.rows[0].name || foxUserKey, id, staffId]);
  if (!mapping.rowCount) throw new MappingConflict('El usuario Fox ya está asociado a otro Legajo.');
  let updated = 0;
  if (id) {
    const snapshot = await db.query(`update public.fox_lead_daily_snapshots set seller_id=$2, team_id=$3 where fox_user_key=$1`, [foxUserKey, id, teamId]);
    await db.query(`update public.fox_leads set seller_id=$2, team_id=$3, updated_at=now() where fox_user_key=$1`, [foxUserKey, id, teamId]);
    updated = snapshot.rowCount || 0;
  }
  if (typeof item.suggestionId === 'string') await db.query(`
    update public.fox_user_mapping_suggestions set status='approved', reviewed_by=$2, reviewed_at=now()
    where id=$1 and status='pending' and fox_user_key=$3 and proposed_staff_member_id=$4
  `, [item.suggestionId, userId, foxUserKey, staffId]);
  return updated;
}
