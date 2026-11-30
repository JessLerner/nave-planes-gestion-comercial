import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { digest } from './read-roster-preview';
import { ReviewError } from './confirm-roster';
import { planRosterBatch, type BatchMember, type BatchRow } from './roster-batch-plan';
import type { Role } from './roster-preview';

const stale = () => new ReviewError(409, 'Cambió el archivo o la nómina. Volvé a revisar el resumen.');
const sourceName = 'ESTRUCTURA RRHH ACTIVA OK';

export async function reviewRosterBatch(db: Pick<PoolClient, 'query'>, actor: string, rows: BatchRow[],
  fileHash: string, confirmation?: string) {
  await db.query(confirmation ? 'begin' : 'begin isolation level repeatable read read only');
  try {
    const assertOwner = async () => {
      const allowed = await db.query(`select 1 from public.profiles p
        join naveplan_private.platform_owner o on o.profile_id=p.id where p.id=$1 and p.role='admin'`, [actor]);
      if (!allowed.rowCount) throw new ReviewError(403, 'Actualizar nómina requiere Administración General.');
    };
    await assertOwner();
    if (confirmation) {
      // Serialize changes and recheck access after acquiring the locks.
      await db.query("set local lock_timeout = '5s'");
      await db.query('lock table public.staff_members, public.profiles, public.teams, public.sellers, public.hr_roles, public.hr_role_source_labels, naveplan_private.platform_owner in share row exclusive mode');
      await assertOwner();
    }

    const members = (await db.query<BatchMember>(`select s.id, s.full_name as name, s.dni::text, s.legajo, s.employment_type as nomina,
      s.active, s.role_id as role, s.area_id as area, s.responsible_staff_id as parent, s.effective_manager_staff_id as manager,
      s.effective_manager_source='manual' as manual, coalesce(s.is_coaching,false) as coaching, coalesce(s.is_freelance,false) as freelance,
      exists(select 1 from public.profiles p where p.staff_member_id=s.id) as linked,
      exists(select 1 from public.profiles p where p.staff_member_id=s.id and p.role::text not in ('gerente','supervisor','vendedor')) as protected,
      (select seller.team_id from public.sellers seller where seller.staff_member_id=s.id order by seller.id limit 1) as team,
      s.roster_incomplete_reason as incomplete, s.roster_sells_in_own_team as "ownTeamSales", s.updated_at::text as revision
      from public.staff_members s order by s.id`)).rows;
    const roles = (await db.query<Role>(`select r.id,r.name,r.area_id as "areaId",r.app_role_mapping as mapping,
      r.creates_seller_record as seller,l.source_label as alias from public.hr_roles r
      left join public.hr_role_source_labels l on l.role_id=r.id where r.active order by r.id,l.source_label`)).rows;
    const plan = planRosterBatch(rows, members, roles);
    const token = digest([actor, fileHash, rows, members, roles, plan.summary]);
    if (!confirmation) return { summary: plan.summary, token };
    if (confirmation !== token || plan.summary.errors.length) throw stale();
    if (!plan.changes.length && !plan.departures.length) {
      await db.query('commit');
      return { summary: plan.summary, token };
    }

    const profileFingerprint = async () => (await db.query<{ value: string }>(
      'select md5(coalesce(string_agg(to_jsonb(p)::text, chr(10) order by p.id),\'\')) as value from public.profiles p'
    )).rows[0].value;
    const before = await profileFingerprint();

    const ids = new Map(plan.changes.filter(entry => !entry.member).map(entry => [entry.key, randomUUID()]));
    const resolveId = (key: string | null) => key && (ids.get(key) ?? key);
    const changes = plan.changes.map(entry => ({
      id: resolveId(entry.key), new: !entry.member, name: entry.row.name, dni: entry.dni,
      legajo: entry.legajo, nomina: entry.row.nomina || null, role: entry.role?.id ?? null, area: entry.role?.areaId ?? null,
      parent: resolveId(entry.parent), manager: resolveId(entry.manager), manual: entry.manual,
      coaching: entry.coaching, freelance: entry.freelance, incomplete: entry.incomplete, "ownTeamSales": entry.ownTeamSales,
    }));
    const payload = JSON.stringify(changes);
    await db.query("select set_config('nave.roster_rebuild_deferred', 'true', true)");
    await db.query("select set_config('nave.allow_manual_manager_reset', 'true', true)");
    // Create every identity before resolving foreign keys, including new parents.
    await db.query(`insert into public.staff_members
      (id,full_name,dni,legajo,employment_type,active,role_id,area_id,is_coaching,is_freelance,source_label)
      select id,name,dni,legajo,nomina,true,role,area,coaching,freelance,$2
      from jsonb_to_recordset($1::jsonb) as r(id uuid,"new" boolean,name text,dni text,legajo text,nomina text,
        role uuid,area uuid,coaching boolean,freelance boolean) where r."new"`, [payload, sourceName]);
    await db.query(`update public.staff_members s set full_name=r.name,legajo=r.legajo,employment_type=r.nomina,
      active=true,role_id=r.role,area_id=r.area,is_coaching=r.coaching,is_freelance=r.freelance,
      responsible_staff_id=r.parent,effective_manager_staff_id=r.manager,
      roster_incomplete_reason=r.incomplete,roster_sells_in_own_team=r."ownTeamSales",
      effective_manager_source=(case when r.manual then 'manual' else 'inherited' end)::public.manager_assignment_source,
      deactivated_at=case when not s.active then null else s.deactivated_at end,
      deactivation_type=case when not s.active then null else s.deactivation_type end,
      deactivation_reason=case when not s.active then null else s.deactivation_reason end,updated_at=now()
      from jsonb_to_recordset($1::jsonb) as r(id uuid,name text,legajo text,nomina text,role uuid,area uuid,
        coaching boolean,freelance boolean,parent uuid,manager uuid,manual boolean,incomplete text,"ownTeamSales" boolean) where s.id=r.id`, [payload]);

    const departureIds = plan.departures.map(member => member.id);
    const reason = 'Ausente en la nómina completa confirmada por Administración General.';
    if (departureIds.length) {
      await db.query(`insert into public.staff_status_events
        (staff_member_id,event_type,reason,supervisor_staff_id,manager_staff_id,created_by)
        select id,'administrative_correction',$2,responsible_staff_id,effective_manager_staff_id,$3
        from public.staff_members where id=any($1::uuid[])`, [departureIds, reason, actor]);
      await db.query(`update public.staff_members set active=false,deactivated_at=now(),
        deactivation_type='administrative_correction',deactivation_reason=$2,updated_at=now() where id=any($1::uuid[])`, [departureIds, reason]);
    }
    await db.query("select set_config('nave.roster_preserve_profiles', 'true', true)");
    await db.query('select public.rebuild_roster_projections_from_legajos()');
    const reactivated = plan.changes.filter(entry => entry.member && !entry.member.active).map(entry => entry.member!.id);
    if (reactivated.length) {
      await db.query('update public.sellers set termination_date=null where active and staff_member_id=any($1::uuid[])', [reactivated]);
    }
    if (before !== await profileFingerprint()) {
      throw new ReviewError(409, 'La proyección intentó modificar cuentas de acceso. Se revirtió el lote.');
    }
    const audit = plan.changes.map(entry => ({
      id: resolveId(entry.key),
      action: entry.member ? 'updated' : 'created',
      event: entry.member && entry.role?.seller && entry.member.parent !== resolveId(entry.parent) ? 'seller_transfer' : 'roster_batch',
      previous: entry.member ? {
        incomplete: entry.member.incomplete,
        active: entry.member.active, role_id: entry.member.role, supervisor_staff_id: entry.member.parent,
        manager_staff_id: entry.member.manager, manager_source: entry.member.manual ? 'manual' : 'inherited', team_id: entry.member.team,
      } : null,
    }));
    await db.query(`insert into public.roster_change_log(entity_type,entity_id,action,before_value,after_value,changed_by)
      select 'staff_member', s.id, r.action,
        case when r.previous is null then null else r.previous || jsonb_build_object('event',r.event) end,
        jsonb_build_object('event',r.event,'active',s.active,'role_id',s.role_id,
          'incomplete',s.roster_incomplete_reason,'supervisor_staff_id',s.responsible_staff_id,'manager_staff_id',s.effective_manager_staff_id,'manager_source',s.effective_manager_source,
          'team_id',(select seller.team_id from public.sellers seller where seller.staff_member_id=s.id order by seller.id limit 1)),$2
      from jsonb_to_recordset($1::jsonb) r(id uuid,action text,event text,previous jsonb)
      join public.staff_members s on s.id=r.id`, [JSON.stringify(audit), actor]);
    await db.query(`insert into public.hr_import_runs(source_name,status,received_rows,summary,created_by)
      values($1,'applied',$2,$3::jsonb,$4)`, [sourceName, rows.length, JSON.stringify({
      ...plan.summary, mode: 'replace', fileHash,
    }), actor]);
    await db.query('commit');
    return { summary: plan.summary, token };
  } catch (error) {
    if (confirmation) await db.query('rollback');
    if (['40001', '40P01', '55P03', '23505'].includes((error as { code?: string }).code ?? '')) throw stale();
    throw error;
  } finally {
    if (!confirmation) await db.query('rollback');
  }
}
