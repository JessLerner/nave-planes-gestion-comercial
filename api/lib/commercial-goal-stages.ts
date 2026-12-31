import type { OperationalPeriod } from '../../src/utils/operationalCalendar';
import { periodState } from '../../src/utils/operationalCalendar';
import { argentinaDate } from '../../src/utils/commercialPeriod';
import type { CommercialStageReport } from '../../src/utils/commercialGoals';
import { databasePool } from './database';

const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');

export const liveCantadasQuery = `
  with scope as materialized (select * from naveplan_private.commercial_goal_scope($1)),
  accepted as (
    select o.external_id,o.brand,
      case when job.app_role_mapping::text is distinct from 'supervisor'
        and exists(select 1 from scope seller_scope where seller_scope.kind='assigned_seller' and seller_scope.recipient_id=s.id)
        then s.id end as seller_id,
      case when exists(select 1 from scope scope_team where scope_team.kind='ideal_team' and scope_team.recipient_id=t.id)
        then t.id end as team_id
    from public.sales_operations o
    join public.source_sync_runs r on r.id=o.source_sync_run_id
    join public.app_control_sale_receipts receipt
      on receipt.run_id=r.id and receipt.operation_id=o.id and receipt.external_id=o.external_id
    cross join lateral (select exists (
      select 1 from public.parte_diario_submissions submission
      where submission.operation_id=o.id and submission.confirmed_at is not null
        and submission.team_id=o.team_id and submission.seller_id=o.seller_id
        and o.external_id='app_control_operaciones:id_ventas:' || submission.sale_id::text
    ) as confirmed) native
    left join public.sellers s on s.id=o.seller_id and s.active
    join public.teams t on t.id=case when native.confirmed then o.team_id else s.team_id end
      and t.active and t.is_sales_team
    left join public.staff_members staff on staff.id=s.staff_member_id and staff.active and staff.roster_incomplete_reason is null
    left join public.hr_roles job on job.id=staff.role_id and job.active
    where o.operation_date between $2::date and $3::date and o.status <> 'caido'
      and to_jsonb(o)->>'cantada_state' is null
      and r.source_key='app_control_operaciones:id_ventas' and r.source_sheet='ID Ventas'
      and (r.imported_by='sync-app-control-sales' or native.confirmed) and r.run_status in ('completed','completed_with_errors')
      and r.completed_at is not null and o.source_updated_at is not null
      and o.external_id ~ '^app_control_operaciones:id_ventas:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      and ((native.confirmed and exists (select 1 from scope v where v.kind='ideal_team' and v.recipient_id=t.id))
        or (not native.confirmed and job.id is not null and (
          exists (select 1 from scope v where v.kind='assigned_seller' and v.recipient_id=s.id)
          or (job.app_role_mapping::text = 'supervisor' and staff.roster_sells_in_own_team
            and t.supervisor_staff_id=staff.id
            and exists (select 1 from scope v where v.kind='ideal_team' and v.recipient_id=t.id))
        )))
      and not exists (
        select 1 from public.source_sync_errors e join public.source_sync_runs rejected on rejected.id=e.run_id
        where e.source_key=o.external_id and rejected.source_key=r.source_key
          and (rejected.id=r.id or rejected.completed_at >= r.completed_at)
      )
  )
  select brand,team_id,seller_id,count(distinct external_id)::int as count
  from accepted group by brand,team_id,seller_id
`;

const unavailableCodes = new Set(['42P01','42703','42883']);

export async function readCommercialGoalStages(
  actor: string, period: OperationalPeriod & { open: boolean }, revisionIds: string[],
): Promise<CommercialStageReport> {
  const today = argentinaDate();
  const dates = periodState(period, today);
  const state = dates === 'open' && !period.open ? 'closed' : dates;
  const report: CommercialStageReport = { cantadas: null, closed: [], state };
  if (state === 'future') return report;

  try {
    if (state === 'open') {
      const result = await pool.query(liveCantadasQuery, [actor, period.start, today]);
      report.cantadas = result.rows;
    } else if (revisionIds.length > 0) {
      const result = await pool.query(`
        select c.goal_revision_id::text as revision, c.stage, c.result
        from naveplan_private.commercial_goal_stage_closures c
        join naveplan_private.commercial_goal_revisions r on r.id=c.goal_revision_id
        join public.profiles p on p.id=$1
        where c.goal_revision_id=any($2::bigint[])
          and (r.kind<>'official_brand' or p.role::text in ('admin','direccion'))
      `, [actor, revisionIds]);
      report.closed = result.rows;
    }
  } catch (error) {
    if (state === 'open' && !unavailableCodes.has((error as { code?: string }).code ?? '')) report.cantadasError = true;
  }
  return report;
}
