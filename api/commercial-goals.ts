import { databasePool } from './lib/database';
import type { ApiRequest, ApiResponse } from './lib/http';
import { verifySupabaseAccessToken } from './session';
import { readCommercialGoalStages } from './lib/commercial-goal-stages';
import type { CommercialGoalsReport } from '../src/utils/commercialGoals';
import { COMMERCIAL_GOAL_BRANDS, COMMERCIAL_GOAL_LABELS } from '../src/utils/commercialGoals';

const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');
const uuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const revision = (value: unknown) => value === null || (typeof value === 'string'
  && /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n);
const wholeGoal = (value: unknown) => typeof value === 'number' && Number.isInteger(value)
  && value >= 0 && value <= 2147483647;
const writeTotal = 'select naveplan_private.write_commercial_total_goal($1,$2,$3,$4,$5,$6,$7)::text as revision';
const writeGoal = 'select naveplan_private.write_commercial_goal($1,$2,$3,$4,$5,$6,$7)::text as revision';
const brandRecipient = '00000000-0000-0000-0000-000000000000';

export async function readCommercialGoals(actor: string, periodId: string | null, configuration = false) {
  const { rows: [report] } = await pool.query(configuration ? configurationQuery : commercialGoalReadQuery, [actor, periodId]);
  return report;
}

export async function saveCommercialGoalBatch(actor: string, period: unknown, changes: unknown) {
  if (!uuid(period) || !Array.isArray(changes) || changes.length === 0 || changes.length > 2000) return null;
  const writes = new Map<string, { query: string; params: unknown[] }>();
  for (const change of changes) {
    if (!change || typeof change !== 'object' || !wholeGoal(change.value) || !revision(change.expectedRevision)) return null;
    const { kind, value, expectedRevision, recipientId, brand } = change;
    const common = [actor, period];
    let key: string;
    let write: { query: string; params: unknown[] };
    if (kind === 'official_brand' && COMMERCIAL_GOAL_BRANDS.some(item => item === brand)) {
      key = brand;
      write = { query: writeGoal, params: [...common, kind, brand, brandRecipient, value, expectedRevision] };
    } else if (kind === 'assigned_seller' && uuid(recipientId)) {
      key = kind + ':' + recipientId.toLowerCase();
      write = { query: writeGoal, params: [...common, kind, '__seller_total__', recipientId, value, expectedRevision] };
    } else if (kind === 'direction' || kind === 'manager' || kind === 'approval') {
      if (!(uuid(recipientId) || (kind === 'direction' && recipientId === null))) return null;
      const proposalId = kind === 'approval' ? change.proposalId : null;
      if (kind === 'approval' && (proposalId === null || !revision(proposalId))) return null;
      key = kind + ':' + (recipientId?.toLowerCase() ?? '');
      write = { query: writeTotal, params: [...common, recipientId, kind, value, expectedRevision, proposalId] };
    } else return null;
    if (writes.has(key)) return null;
    writes.set(key, write);
  }
  const client = await pool.connect();
  let discardClient = false;
  try {
    await client.query('begin');
    const saved: { revision: string }[] = [];
    for (const write of writes.values()) {
      const { rows: [row] } = await client.query<{ revision: string }>(write.query, write.params);
      saved.push(row);
    }
    await client.query('commit');
    return saved;
  } catch (error) {
    try { await client.query('rollback'); } catch { discardClient = true; }
    throw error;
  } finally {
    client.release(discardClient);
  }
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ message: 'Método no permitido.' });
  try {
    const identity = await verifySupabaseAccessToken(req);
    if (!identity) return res.status(401).json({ message: 'Sesión no válida.' });
    if (req.method === 'GET' && req.query?.view === 'total') {
      const period = req.query?.period;
      if (!uuid(period)) return res.status(400).json({ message: 'Período inválido.' });
      const { rows } = await pool.query(
        'select * from naveplan_private.read_commercial_total_goals($1,$2)', [identity.id, period]);
      return res.status(200).json({ rows });
    }
    if (req.method === 'GET') {
      const id = req.query?.period;
      if (id !== undefined && !uuid(id)) return res.status(400).json({ message: 'Período inválido.' });
      const configuration = req.query?.view === 'configuration';
      if (configuration && !id) return res.status(400).json({ message: 'Elegí un período comercial.' });
      const { authorized, totalHistory, teamLabels, ...report } = await readCommercialGoals(identity.id, id ?? null, configuration) as CommercialGoalsReport & {
        authorized: boolean; totalHistory: unknown; teamLabels: unknown;
      };
      if (!authorized) return res.status(403).json({ message: 'Sin acceso a objetivos comerciales.' });
      if (id && !report.periodId) return res.status(404).json({ message: 'Período inexistente.' });
      if (configuration) return res.status(200).json({ ...report, totalHistory, teamLabels });
      if (req.query?.view === 'seller-total') {
        return res.status(200).json({
          ...report,
          history: report.history.filter(row => row.kind === 'assigned_seller' && String(row.brand) === '__seller_total__'),
          targets: report.targets.filter(row => row.kind === 'assigned_seller'),
        });
      }
      report.history = report.history.filter(row => String(row.brand) !== '__seller_total__');
      const period = report.periods.find(item => item.id === report.periodId);
      if (period) report.stages = await readCommercialGoalStages(identity.id, period, report.history.map(row => row.id));
      return res.status(200).json(report);
    }

    const body = req.body as Record<string, unknown> | null | undefined;
    if (body?.view === 'batch') {
      const revisions = await saveCommercialGoalBatch(identity.id, body.periodId, body.changes);
      return revisions ? res.status(200).json({ revisions })
        : res.status(400).json({ message: 'Revisá los objetivos y sus valores.' });
    }
    if (body?.view === 'total') {
      if (!uuid(body.periodId) || (body.teamId !== null && !uuid(body.teamId))
        || !['proposal','approval','direction','manager'].includes(String(body.kind))
        || !wholeGoal(body.value)
        || !revision(body.expectedRevision) || !revision(body.proposalId)) {
        return res.status(400).json({ message: 'Revisá los datos de la meta.' });
      }
      const { rows: [row] } = await pool.query(
        writeTotal,
        [identity.id,body.periodId,body.teamId,body.kind,body.value,body.expectedRevision,body.proposalId]);
      return res.status(200).json(row);
    }
    if (!body || !uuid(body.periodId) || !uuid(body.recipientId)
      || typeof body.kind !== 'string' || !Object.hasOwn(COMMERCIAL_GOAL_LABELS, body.kind)
      || !(COMMERCIAL_GOAL_BRANDS.some(brand => brand === body.brand)
        || (body.kind === 'assigned_seller' && body.brand === '__seller_total__'))
      || !wholeGoal(body.value) || !revision(body.expectedRevision)) {
      return res.status(400).json({ message: 'Revisá el período, la marca, el destinatario y el valor del objetivo.' });
    }
    const { rows: [row] } = await pool.query(
      writeGoal,
      [identity.id, body.periodId, body.kind, body.brand, body.recipientId, body.value, body.expectedRevision],
    );
    return res.status(200).json(row);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === '42501') return res.status(403).json({ message: 'Objetivo fuera de tu alcance.' });
    if (code === 'P0002') return res.status(404).json({ message: 'Período inexistente.' });
    if (code === '55000') return res.status(409).json({ message: 'El período está cerrado o todavía no comenzó.' });
    if (code === '40001') return res.status(409).json({ message: 'Otra sesión modificó el objetivo. Actualizá los datos antes de guardar.' });
    return res.status(503).json({ message: 'Los objetivos comerciales no están disponibles.' });
  }
}

const goalReadQuery = (configuration: boolean) => `
    with scope as materialized (select * from naveplan_private.commercial_goal_scope($1)),
    actor as (select role::text, staff_member_id from public.profiles where id = $1),
    periods as (
      select p.id, p.start_date::text as start, p.end_date::text as end,
        p.commercial_closed_at is not null as closed,
        p.commercial_closed_at is null
          and (now() at time zone 'America/Argentina/Buenos_Aires')::date between p.start_date and p.end_date as open
      from public.monthly_config p
    ),
    chosen as (
      select id, open from periods
      where id = $2::uuid or ($2::uuid is null and open and (select count(*) from periods where open) = 1)
      order by start desc, id limit 1
    ), revisions as materialized (
      select r.*, first_value(r.id) over (partition by r.kind, r.brand, r.recipient_id order by r.id desc) as head_id
      from chosen c join naveplan_private.commercial_goal_revisions r on r.period_id = c.id
    ), visible_heads as (
      select r.id from revisions r cross join chosen c cross join actor a
      where r.id = r.head_id and exists(select 1 from scope) and (
        r.kind = 'official_brand'
        or (c.open and exists(select 1 from scope s where s.kind = r.kind and s.recipient_id = r.recipient_id))
        or (not c.open and (
          a.role in ('admin','direccion')
          or (
            ((${configuration} and r.kind = 'assigned_seller' and r.brand = '__seller_total__')
              or exists(select 1 from scope s where s.kind = r.kind and s.recipient_id = r.recipient_id)
              or (r.kind in ('assigned_seller','suggested_seller') and exists (
                select 1 from public.sellers seller
                join public.staff_members staff on staff.id = seller.staff_member_id
                join public.hr_roles job on job.id = staff.role_id
                where seller.id = r.recipient_id and job.app_role_mapping::text = 'supervisor'
              )))
            and ((a.role = 'gerente' and r.manager_staff_id = a.staff_member_id)
              or (a.role = 'supervisor' and r.supervisor_staff_id = a.staff_member_id))
          )
        ))
      )
    )${configuration ? `, scoped_totals as (
      select r.*, author.full_name as actor_name
      from chosen c join naveplan_private.commercial_total_goal_revisions r on r.period_id = c.id
      cross join actor a
      left join public.profiles author on author.id = r.actor_id
      where exists(select 1 from scope) and (
        a.role in ('admin','direccion') and (not c.open or r.team_id is null)
        or exists(select 1 from scope s where s.kind = 'ideal_team' and s.recipient_id = r.team_id)
      )
    )` : ''}, visible_revisions as (
      select r.* from revisions r join visible_heads h on h.id = r.head_id
      cross join chosen c cross join actor a
      where not (${configuration} and not c.open and r.kind = 'assigned_seller' and r.brand = '__seller_total__')
        or a.role in ('admin','direccion')
        or (a.role = 'supervisor' and r.supervisor_staff_id = a.staff_member_id)
        or (a.role = 'gerente' and r.manager_staff_id = a.staff_member_id)
    )${configuration ? `, visible_teams as (
      select t.id, t.name, staff.full_name as supervisor
      from public.teams t
      left join lateral (
        select (array_agg(distinct r.supervisor_staff_id))[1] as id
        from visible_revisions r
        where r.team_id = t.id and r.id = r.head_id and r.supervisor_staff_id is not null
        having count(distinct r.supervisor_staff_id) = 1
      ) historical on true
      left join public.staff_members staff on staff.id = historical.id
      where not (select open from chosen)
        and (exists(select 1 from visible_revisions r where r.team_id = t.id)
          or exists(select 1 from scoped_totals r where r.team_id = t.id))
      union all
      select s.recipient_id, s.recipient_name, staff.full_name
      from scope s left join public.staff_members staff on staff.id = s.supervisor_staff_id
      where (select open from chosen) and s.kind = 'ideal_team'
    )` : ''}
    select exists(select 1 from scope) as authorized,
      (select id from chosen) as "periodId",
      coalesce((select jsonb_agg(p order by p.start desc, p.id) from periods p), '[]') as periods,
      coalesce((select jsonb_agg(jsonb_build_object(
        'kind', s.kind, 'recipient_id', s.recipient_id, 'recipient_name', s.recipient_name,
        'team_id', case when exists (select 1 from scope t where t.kind='ideal_team' and t.recipient_id=s.team_id) then s.team_id end,
        'editable', s.editable and coalesce((select open from chosen),false)
      ) order by s.kind, s.recipient_name, s.recipient_id) from scope s), '[]') as targets,
      coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id::text, 'kind', r.kind, 'brand', r.brand, 'recipient_id', r.recipient_id,
        'recipient_name', r.recipient_name, 'previous_value', r.previous_value, 'value', r.value,
        'team_id', case when exists (select 1 from scope t where t.kind='ideal_team' and t.recipient_id=r.team_id)
          or exists(select 1 from actor a where a.role in ('admin','direccion'))
          or (${configuration} and not (select open from chosen) and r.kind = 'assigned_seller' and r.brand = '__seller_total__'
            and exists(select 1 from actor a where
              (a.role = 'supervisor' and r.supervisor_staff_id = a.staff_member_id)
              or (a.role = 'gerente' and r.manager_staff_id = a.staff_member_id))) then r.team_id end,
        'actor_name', author.full_name, 'changed_at', r.changed_at
      ) order by r.id desc)
        from visible_revisions r
        left join public.profiles author on author.id = r.actor_id), '[]') as history
      ${configuration ? `, coalesce((select jsonb_agg(jsonb_build_object(
        'id', r.id::text, 'team_id', r.team_id, 'kind', r.kind, 'value', r.value,
        'proposal_id', r.proposal_id::text, 'actor_name', r.actor_name, 'changed_at', r.created_at
      ) order by r.id desc) from scoped_totals r), '[]') as "totalHistory",
      coalesce((select jsonb_agg(t order by t.name,t.id) from visible_teams t), '[]') as "teamLabels"` : ''}
  `;
export const commercialGoalReadQuery = goalReadQuery(false);
export const configurationQuery = goalReadQuery(true);
