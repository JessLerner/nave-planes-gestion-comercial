import { readScoringPresentationEvidence, type PresentationCandidate } from './lib/commercial-scoring-presentations';
import type { ScoringSnapshotStore } from './lib/scoring-snapshot';
import { databasePool } from './lib/database';
import type { ApiRequest, ApiResponse } from './lib/http';
import { organizationalAccessContextSelf } from './lib/organizational-access';
import { argentinaDate, commercialMonthBounds, type ConfiguredCommercialPeriod } from '../src/utils/commercialPeriod';

const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');

export default async function handler(req: ApiRequest, res: ApiResponse, scoringStore?: ScoringSnapshotStore) {
  if (req.method !== 'GET') return res.status(405).json({ message: 'Método no permitido.' });
  const authorization = req.headers?.authorization;
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
    return res.status(401).json({ message: 'Sesión no válida.' });
  }
  const today = argentinaDate();
  const month = req.query?.month ?? today.slice(0, 7);
  const bounds = typeof month === 'string' ? commercialMonthBounds(month) : null;
  if (!bounds || typeof month !== 'string') return res.status(400).json({ message: 'Mes inválido.' });
  const selection = req.query?.period;
  if (selection !== undefined && (typeof selection !== 'string' ||
    !/^(calendar|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(selection))) {
    return res.status(400).json({ message: 'Período inválido.' });
  }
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

    const requestedId = selection && selection !== 'calendar' ? selection : null;
    const configured = await pool.query<ConfiguredCommercialPeriod & { closed: boolean }>(
      'select id, start_date::text as start, end_date::text as end, ' +
      'default_team_target_per_seller as target, commercial_closed_at is not null as closed ' +
      'from public.monthly_config where now() is not null and ' +
      '(($1::uuid is not null and id = $1) or ($1::uuid is null and start_date <= $3::date and end_date >= $2::date)) ' +
      'order by start_date desc, id', [requestedId, bounds.start, bounds.end]);
    const active = configured.rows.filter(period => !period.closed && period.start <= today && today <= period.end);
    const official = requestedId ? configured.rows[0]
      : selection !== 'calendar' && active.length === 1 ? active[0] : undefined;
    if (requestedId && !official) return res.status(404).json({ message: 'El período no existe.' });
    if (!official && selection !== 'calendar') return res.status(409).json({ message: 'No hay un período comercial vigente.' });
    const period = {
      id: official?.id,
      start: official?.start ?? bounds.start,
      end: official?.end ?? bounds.end,
      target: official?.target ?? null,
      open: Boolean(official && active.some(item => item.id === official.id)),
    };

    const { actor } = context;
    const through = period.end < today ? period.end : today;
    const rosterMode = official && !period.open ? (period.start > today ? 'future' : 'historical') : null;
    const [result, totalGoals, globalCantadas] = await Promise.all([
      pool.query(commercialPerformanceQuery, [context.scope.teamIds, actor.role, actor.staffMemberId,
        context.scope.staffIds, period.start, through, period.open, selection === 'calendar' && month === today.slice(0, 7), rosterMode]),
      period.id && actor.profileId && ['admin', 'direccion', 'gerente', 'supervisor'].includes(actor.role ?? '')
        ? pool.query('select * from naveplan_private.read_commercial_total_goals($1,$2) where now() is not null',
          [actor.profileId, period.id]).then(result => result.rows).catch(() => undefined)
        : undefined,
      actor.role === 'admin'
        ? pool.query(globalCantadasQuery, [period.start, through]).then(({ rows }) => rows[0])
        : undefined,
    ]);
    const report = result.rows[0];
    const visibleSellerTeams = new Set<string>(report.sellers.map((seller: { id: string; team_id: string }) => seller.team_id + "/" + seller.id));
    const confirmations = ['admin', 'direccion', 'supervisor', 'gerente'].includes(context.actor.role ?? '')
      ? await pool.query(`
          select o.team_id, o.seller_id, o.brand, count(distinct c.operation_id)::integer as count
          from presentation_private.effective_confirmations c
          join public.sales_operations o on o.id = c.operation_id
          where o.team_id = any($1::uuid[])
            and c.confirmed_at >= ($2::date::timestamp at time zone 'America/Argentina/Buenos_Aires')
            and c.confirmed_at < (($3::date + 1)::timestamp at time zone 'America/Argentina/Buenos_Aires')
            and now() is not null
          group by o.team_id, o.seller_id, o.brand
        `, [
          report.teams.filter((team: { id: string }) => team.id !== 'exception').map((team: { id: string }) => team.id),
          period.start,
          through,
        ]).then(result => result.rows.map(row => ({
          ...row,
          seller_id: visibleSellerTeams.has(row.team_id + "/" + row.seller_id) ? row.seller_id : null,
        }))).catch(() => null)
      : undefined;
    let externalPresentations = null;
    if (scoringStore && actor.profileId && (actor.role === 'supervisor' || actor.role === 'gerente')) {
      const profileId = actor.profileId;
      const role = actor.role;
      const evidence = await readScoringPresentationEvidence(
        pool, scoringStore, { id: profileId, role, staff_member_id: actor.staffMemberId }, async () => {
          const { rows } = await pool.query<PresentationCandidate>(externalPresentationCandidatesQuery, [
            context.scope.teamIds, role, actor.staffMemberId, context.scope.staffIds, period.start,
            through, period.open, false, rosterMode,
          ]);
          return rows;
        });
      if (evidence.status === 'available') {
        const { externalUndated, pending } = evidence;
        externalPresentations = { externalUndated, pending };
      }
    }
    return res.status(200).json({ ...report, confirmations, externalPresentations, totalGoals, globalCantadas, period, month, today, periods: configured.rows.map(({ id, start, end, closed }) => ({ id, start, end, closed })) });
  } catch {
    return res.status(503).json({ message: 'No se pudo consultar el alcance y los resultados comerciales.' });
  }
}

export const globalCantadasQuery = `
  with confirmed as materialized (
    select o.id, o.operation_date, o.brand, o.total_collected, t.id is null as without_team
    from public.sales_operations o
    left join public.teams t on t.id = o.team_id and t.is_sales_team
    where o.operation_date between $1::date and $2::date
      and o.status <> 'caido' and o.cantada_state is null
      and starts_with(o.external_id, 'app_control_operaciones:id_ventas:')
      and exists (
        select 1 from public.app_control_sale_receipts r
        where r.operation_id = o.id and r.external_id = o.external_id
      )
  )
  select count(*)::integer as total,
    count(*) filter (where without_team)::integer as "withoutTeam",
    round(avg(total_collected) filter (where total_collected > 0 and total_collected < 'Infinity'::numeric), 2) as ticket,
    count(*) filter (where total_collected > 0 and total_collected < 'Infinity'::numeric)::integer as priced,
    coalesce((select jsonb_agg(d order by d.day) from (
      select operation_date::text as day, count(*)::integer as units
      from confirmed group by operation_date
    ) d), '[]') as daily,
    coalesce((select jsonb_agg(d order by d.day, d.brand) from (
      select operation_date::text as day, brand, count(*)::integer as units,
        count(*) filter (where total_collected > 0 and total_collected < 'Infinity'::numeric)::integer as priced,
        sum(total_collected) filter (where total_collected > 0 and total_collected < 'Infinity'::numeric) as collected
      from confirmed group by operation_date, brand
    ) d), '[]') as breakdown
  from confirmed
`;

const commercialPerformanceScope = `
      with scoped_teams as (
        select t.id, t.name,
               case when $7::boolean then supervisor.full_name end as supervisor,
               case when $7::boolean then manager.full_name end as manager,
               case when $7::boolean then manager.id end as manager_id,
               case when $7::boolean then t.target_override end as target_override
        from public.teams t
        join public.staff_members supervisor on supervisor.id = t.supervisor_staff_id and supervisor.active
        join public.hr_roles role on role.id = supervisor.role_id and role.app_role_mapping = 'supervisor'
        left join public.staff_members manager on manager.id = supervisor.effective_manager_staff_id
        where t.active and t.is_sales_team and t.id = any($1::uuid[]) and now() is not null
          and ($2::text <> 'gerente' or manager.id = $3::uuid)
          and ($2::text <> 'supervisor' or supervisor.id = $3::uuid)
        union
        select t.id, t.name, null, null, null, null
        from public.teams t
        where not $7::boolean and $2::text in ('admin', 'rrhh', 'direccion') and t.is_sales_team
          and exists (
            select 1 from public.sales_operations o where o.team_id = t.id
              and o.operation_date between $5::date and $6::date and o.status <> 'caido'
          )
      ), visible_sellers as (
        select s.id, s.team_id, s.full_name as name, s.individual_target,
               coalesce(job.app_role_mapping = 'supervisor', false) as is_supervision,
               s.active and staff.active and staff.roster_incomplete_reason is null and job.active
                 and case when job.app_role_mapping = 'supervisor' then
                   staff.roster_sells_in_own_team and exists (
                     select 1 from public.teams own_team
                     where own_team.id = s.team_id and own_team.supervisor_staff_id = staff.id
                   )
                 else job.creates_seller_record end as can_contribute
        from public.sellers s
        join public.staff_members staff on staff.id = s.staff_member_id
        left join public.hr_roles job on job.id = staff.role_id
        where staff.id = any($4::uuid[])
          and ($2::text <> 'gerente' or (
            staff.active and staff.effective_manager_staff_id = $3::uuid
          ))
          and ($2::text in ('admin', 'rrhh', 'direccion') or staff.active and s.active)
      ), current_contributors as (
        select s.id, coalesce(t.id::text, 'exception') as team_id, s.name, s.individual_target, s.is_supervision
        from visible_sellers s
        left join scoped_teams t on t.id = s.team_id
        where s.can_contribute and (t.id is not null or (
          $7::boolean and $2::text = 'gerente'
          and exists (select 1 from public.teams assigned where assigned.id = s.team_id
            and assigned.active and assigned.is_sales_team)
        ))
      ), current_sellers as (
        select id, team_id, name, individual_target from current_contributors where not is_supervision
      ), attributed_sales as (
        select case
                 when native.confirmed or ($7::boolean and inactive_staff.id is not null) then o.team_id
                 when $7::boolean then seller.team_id
                 when o.team_id is null and o.cantada_source is not null
                   and starts_with(o.external_id, 'app_control_operaciones:id_ventas:')
                   and visible.team_id <> 'exception'
                   and not exists (
                     select 1 from public.monthly_config p
                     where o.operation_date between p.start_date and p.end_date
                   )
                 then seller.team_id
                 else o.team_id
               end as team_id,
               o.seller_id, o.brand, o.operation_date, o.total_collected, o.status, o.scoring_status, o.id, o.cantada_source, to_jsonb(o)->>'cantada_state' as cantada_state,
               starts_with(o.external_id, 'app_control_operaciones:id_ventas:') as cantada,
               native.confirmed as native_confirmed,
               (not native.confirmed and $7::boolean and $2::text = 'gerente' and visible.team_id = 'exception') as manager_seller
        from public.sales_operations o
        left join public.sellers historical_seller on historical_seller.id = o.seller_id
        left join public.staff_members inactive_staff on inactive_staff.id = historical_seller.staff_member_id and not inactive_staff.active
        left join public.sellers seller on seller.id = historical_seller.id and seller.active
        left join public.staff_members staff on staff.id = seller.staff_member_id and staff.active
        left join current_contributors visible on visible.id = o.seller_id
        cross join lateral (select exists (
          select 1 from public.parte_diario_submissions receipt
          where receipt.operation_id = o.id and receipt.confirmed_at is not null
            and receipt.team_id = o.team_id and receipt.seller_id = o.seller_id
            and o.external_id = 'app_control_operaciones:id_ventas:' || receipt.sale_id::text
        ) as confirmed) native
        where o.operation_date between $5::date and $6::date
          and (not $7::boolean or native.confirmed
            or (staff.id is not null and visible.id is not null)
            or (inactive_staff.id is not null and o.team_id is not null))
      ), scoped_operations as (
        select coalesce(t.id::text, 'exception') as team_id, a.seller_id, a.brand, a.operation_date, a.total_collected, a.status, a.scoring_status, a.id, a.cantada_source, a.cantada_state, a.cantada
        from attributed_sales a
        left join scoped_teams t on t.id = a.team_id
          and not exists (
            select 1 from current_contributors cs
            where not a.native_confirmed and $7::boolean and cs.id = a.seller_id and cs.team_id = 'exception'
          )
        where t.id is not null or a.manager_seller
      ), sales as (
        select team_id, seller_id, brand, count(*)::integer as count,
               count(distinct id) filter (where cantada and cantada_state is null)::integer as cantadas
        from scoped_operations where status <> 'caido' group by team_id, seller_id, brand
      ), historical_supervision_sellers as (
        select s.id, t.id::text as team_id, s.name, null::integer as individual_target
        from visible_sellers s
        join public.sellers seller on seller.id = s.id
        join lateral (
          select change.after_value as snapshot
          from public.roster_change_log change
          where change.entity_type = 'staff_member' and change.entity_id = seller.staff_member_id
            and change.created_at < (($6::date + 1)::timestamp at time zone 'America/Argentina/Buenos_Aires')
          order by change.created_at desc, change.id desc limit 1
        ) audit on true
        join scoped_teams t on t.id::text = audit.snapshot->>'team_id'
        join public.hr_roles job on job.id::text = audit.snapshot->>'role_id'
        where $2::text = 'supervisor' and $9::text = 'historical'
          and audit.snapshot->>'supervisor_staff_id' = $3::uuid::text
          and audit.snapshot->>'active' = 'true'
          and audit.snapshot->'incomplete' = 'null'::jsonb
          and job.creates_seller_record and job.app_role_mapping::text is distinct from 'supervisor'
      ), report_sellers as (
        select * from current_sellers where $7::boolean or ($2::text = 'supervisor' and $9::text = 'future')
        union
        select * from historical_supervision_sellers
        union
        select distinct s.id, sales.team_id, s.name, null::integer as individual_target
        from sales
        join visible_sellers s on s.id = sales.seller_id
        where not $7::boolean and not s.is_supervision
      ), active_vendor_staff as (
        select staff.id, staff.roster_incomplete_reason is not null as incomplete,
          exists (
            select 1 from current_sellers c join public.sellers s on s.id = c.id
            where s.staff_member_id = staff.id and c.team_id <> 'exception'
          ) as covered
        from public.staff_members staff
        join public.hr_roles job on job.id = staff.role_id
        where $2::text in ('admin','direccion') and staff.id = any($4::uuid[])
          and staff.active and job.name = 'Vendedor'
      ), report_teams as (
        select id::text as id, name, supervisor, manager, manager_id, target_override from scoped_teams
        union all
        select 'exception', 'Vendedores asignados a mi gerencia', null, null, null, null
        where exists (select 1 from report_sellers where team_id = 'exception')
          or exists (select 1 from sales where team_id = 'exception')
      )
`;

export const externalPresentationCandidatesQuery = `${commercialPerformanceScope}
      select o.id as "operationId", o.team_id as "teamId", o.brand, sale.subscription_number as sx,
             sale.model, c.confirmed_at::text as "internalConfirmedAt"
      from scoped_operations o
      join public.sales_operations sale on sale.id = o.id
      left join presentation_private.effective_confirmations c on c.operation_id = o.id
      where o.status <> 'caido' and o.team_id <> 'exception' and not $8::boolean
`;

export const commercialPerformanceQuery = `${commercialPerformanceScope}
      select case when $2::text in ('admin','direccion') then (
               select jsonb_build_object(
                 'roster', (select jsonb_build_object(
                   'active', count(*), 'covered', count(*) filter (where covered),
                   'incomplete', count(*) filter (where incomplete),
                   'uncovered', count(*) filter (where not covered and not incomplete)
                 ) from active_vendor_staff),
                 'ticket', round(avg(total_collected) filter (where total_collected > 0 and total_collected < 'Infinity'::numeric), 2),
                 'priced', count(*) filter (where total_collected > 0 and total_collected < 'Infinity'::numeric),
                 'daily', (select jsonb_agg(d order by d.day) from (
                   select operation_date::text as day, count(*) as units
                   from scoped_operations where status <> 'caido' group by operation_date
                 ) d)
               ) from scoped_operations where status <> 'caido'
             ) end as overview,
             coalesce((select jsonb_agg(row_to_json(m)) from (
               select o.team_id, s.id as seller_id, o.brand,
                 count(*) filter (where o.status <> 'caido' and o.scoring_status = 'approved') as approved,
                 count(*) filter (where o.status <> 'caido' and o.scoring_status = 'rejected') as rejected,
                 count(*) filter (where o.status <> 'caido' and o.cantada_state is null
                   and lower(trim(coalesce(nullif(trim(o.cantada_source #>> '{fields,condition}'),''), (
                     select receipt.payload->>'senaOCompleta' from public.parte_diario_submissions receipt
                     where receipt.operation_id = o.id and receipt.confirmed_at is not null
                   )))) = 'seña')::integer as observed_deposits
               from scoped_operations o left join report_sellers s on s.id=o.seller_id and s.team_id=o.team_id
               group by o.team_id,s.id,o.brand
             ) m), '[]') as operations_metrics,
             coalesce((select jsonb_agg(t order by t.name, t.id) from report_teams t), '[]') as teams,
             coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'team_id', s.team_id, 'name', s.name)
               order by s.name, s.id) from current_sellers s
               where $8::boolean and s.team_id <> 'exception'), '[]') as current_roster,
             coalesce((select jsonb_agg(s order by s.name, s.id, s.team_id) from report_sellers s), '[]') as sellers,
             coalesce((select jsonb_agg(jsonb_build_object('team_id', sales.team_id,
               'seller_id', s.id, 'brand', sales.brand, 'count', sales.count))
               from sales left join report_sellers s on s.id = sales.seller_id and s.team_id = sales.team_id), '[]') as sales,
             coalesce((select jsonb_agg(jsonb_build_object('team_id', sales.team_id,
               'seller_id', s.id, 'brand', sales.brand, 'count', sales.cantadas))
               from sales left join report_sellers s on s.id = sales.seller_id and s.team_id = sales.team_id
               where sales.cantadas > 0), '[]') as cantadas,
             coalesce((select jsonb_agg(d order by d.day, d.team_id, d.brand) from (
               select operation_date::text as day, team_id, brand, count(distinct id)::integer as units,
                 count(*) filter (where total_collected > 0 and total_collected < 'Infinity'::numeric)::integer as priced,
                 sum(total_collected) filter (where total_collected > 0 and total_collected < 'Infinity'::numeric) as collected
               from scoped_operations where cantada and cantada_state is null and status <> 'caido'
               group by operation_date, team_id, brand
             ) d), '[]') as "cantadasBreakdown"
    `;
