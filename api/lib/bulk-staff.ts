import type { PoolClient } from 'pg';
import { ReviewError } from './confirm-roster';
import { digest } from './read-roster-preview';
import { deactivateStaff } from './deactivate-staff';

type Database = Pick<PoolClient, 'query'>;
type Viewer = { role: string; staff_member_id: string | null; delegated: boolean };
const uuid = (v: unknown): v is string => typeof v === 'string' &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v);
const stale = () => new ReviewError(409, 'La selección o la estructura cambió. Volvé a revisar los cambios.');

function parse(input: unknown) {
  const b = input as Record<string, unknown>;
  if (!b || (b.step !== 'preview' && b.step !== 'apply') ||
      (b.action !== 'transfer' && b.action !== 'terminate') ||
      !Array.isArray(b.ids) || !b.ids.length || !b.ids.every(uuid) ||
      new Set(b.ids).size !== b.ids.length) throw new ReviewError(400, 'Revisá la selección de Legajos.');
  const ids: string[] = [...b.ids].sort();
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  if (reason.length > 2000) throw new ReviewError(400, 'El motivo admite hasta 2000 caracteres.');
  const terminate = b.action === 'terminate';
  const date = typeof b.date === 'string' ? b.date : '';
  if (terminate && (!reason || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))
      || new Date(date).toISOString().slice(0, 10) !== date)) throw new ReviewError(400, 'Indicá fecha válida y motivo de baja.');
  if (!terminate && (!uuid(b.destination) || ids.includes(b.destination)))
    throw new ReviewError(400, 'Elegí un supervisor fuera de la selección.');
  const apply = b.step === 'apply';
  if (apply && (typeof b.token !== 'string' || !/^[a-f0-9]{64}$/.test(b.token) ||
      (terminate && b.confirmTermination !== true))) throw new ReviewError(400, 'Falta confirmar la revisión.');
  return { apply, token: b.token, plan: { ids, terminate, date: terminate ? date : null, reason,
    destination: terminate ? null : b.destination as string } };
}

async function authorize(db: Database, actor: string, terminate: boolean) {
  const viewer = (await db.query<Viewer>(`select p.role, p.staff_member_id,
    exists(select 1 from public.profile_access_permissions where profile_id=p.id and capability='manage_legajos') delegated
    from public.profiles p where p.id=$1`, [actor])).rows[0];
  const global = ['admin','direccion','rrhh'].includes(viewer?.role);
  if (!viewer || (!global && (terminate || (viewer.role !== 'gerente' && !viewer.delegated))) ||
      (viewer.role === 'gerente' && !viewer.staff_member_id)) throw new ReviewError(403, 'Sin permiso para esta acción.');
  return viewer;
}

type Member = {
  id: string; name: string; parent: string | null; parent_name: string | null; manager: string | null;
  manual: boolean; incomplete: boolean; mapping: string | null; seller: boolean; team: string | null;
  valid_role: boolean; linked: boolean; notice: boolean; revision: string; dependents: number;
};

export async function bulkStaff(db: Database, actor: string, input: unknown) {
  const { apply, token, plan } = parse(input);
  const { ids, destination, terminate, date, reason } = plan;
  await db.query(apply ? 'begin' : 'begin isolation level repeatable read read only');
  try {
    let viewer = await authorize(db, actor, terminate);
    if (apply) {
      await db.query("set local lock_timeout = '5s'");
      // Same lock order as the roster import. Re-read scope and revision under the locks.
      await db.query(`lock table public.staff_members, public.profiles, public.teams, public.sellers,
        public.hr_roles, public.profile_access_permissions, public.staff_departure_notices in share row exclusive mode`);
      viewer = await authorize(db, actor, terminate);
    }
    const all = destination ? [...ids, destination] : ids;
    const rows = (await db.query<Member>(`select s.id, s.full_name as name, s.updated_at::text revision, s.role_id,
      s.responsible_staff_id parent, p.full_name parent_name, s.effective_manager_staff_id manager,
      s.effective_manager_source='manual' as manual, s.roster_incomplete_reason is not null incomplete,
      r.app_role_mapping as mapping, r.active valid_role, r.creates_seller_record seller,
      exists(select 1 from public.profiles where staff_member_id=s.id) linked,
      exists(select 1 from public.staff_departure_notices where $3::boolean and staff_member_id=s.id
        and status in ('PENDIENTE_REVISION','OBSERVADO')) notice,
      (select count(*)::int from public.staff_members child where child.active and child.responsible_staff_id=s.id
        and not(child.id=any($2::uuid[]))) dependents,
      (select t.id from public.teams t where t.supervisor_staff_id=s.id and t.active and t.is_sales_team
        order by t.created_at,t.id limit 1) own_team,
      (select v.team_id from public.sellers v where v.staff_member_id=s.id order by v.id limit 1) team
      from public.staff_members s left join public.hr_roles r on r.id=s.role_id
      left join public.staff_members p on p.id=s.responsible_staff_id
      where s.active and s.id=any($1::uuid[]) order by s.id`, [all, ids, ['admin','direccion','rrhh'].includes(viewer.role)])).rows;
    if (rows.length !== all.length) throw stale();
    if (viewer.role === 'gerente' && rows.some(row => row.incomplete || row.manager !== viewer.staff_member_id))
      throw new ReviewError(403, 'Seleccioná legajos y supervisor de tu estructura vigente.');
    const target = rows.find(row => row.id === destination);
    const selected = rows.filter(row => row.id !== destination);
    if (terminate) {
      if (selected.some(row => row.linked)) throw new ReviewError(409, 'Hay cuentas vinculadas. Revocá o reasigná el acceso antes de la baja.');
    } else {
      if (!target || !target.valid_role || target.mapping !== 'supervisor' || target.seller || target.incomplete)
        throw new ReviewError(409, 'El destino debe ser un supervisor activo con Legajo completo.');
      if (selected.some(row => !row.valid_role || row.incomplete))
        throw new ReviewError(409, 'Completá los legajos y revisá sus cargos antes del traslado.');
      if ((await db.query(`with recursive chain as (
        select id,responsible_staff_id from public.staff_members where id=$1
        union select s.id,s.responsible_staff_id from public.staff_members s join chain c on s.id=c.responsible_staff_id
      ) select 1 from chain where id=any($2::uuid[]) limit 1`, [destination, ids])).rowCount)
        throw new ReviewError(409, 'El traslado formaría un ciclo en la jerarquía.');
    }
    const changed = selected.filter(row => terminate || row.parent !== destination);
    if (!changed.length) throw new ReviewError(409, 'Todos los seleccionados ya tienen ese responsable.');
    const fingerprint = digest([actor, viewer, plan, rows]);
    if (!apply) {
      await db.query('rollback');
      return { token: fingerprint, destination: target?.name, count: changed.length,
        rows: selected.map(r => ({ id:r.id, name:r.name, parent:r.parent_name, manual:r.manual,
          notice:r.notice, dependents:r.dependents, changes:terminate || r.parent !== destination })) };
    }
    if (token !== fingerprint) throw stale();
    await db.query("select set_config('nave.roster_rebuild_deferred','true',true)");
    if (terminate) {
      for (const row of changed) await deactivateStaff(db, row.id, actor, date!, reason);
    } else {
      const result = await db.query(`update public.staff_members set responsible_staff_id=$2, updated_at=now()
        where active and id=any($1::uuid[])`, [changed.map(row => row.id), destination]);
      if (result.rowCount !== changed.length) throw stale();
    }
    // Let Legajos resolve inherited managers and keep manual exceptions intact.
    await db.query("select set_config('nave.roster_preserve_profiles','true',true)");
    await db.query('select public.rebuild_roster_projections_from_legajos()');
    if (!terminate) {
      const before = changed.map(row => ({ id:row.id, event:row.seller ? 'seller_transfer' : 'responsible_change',
        supervisor_staff_id:row.parent, manager_staff_id:row.manager, team_id:row.team }));
      const log = await db.query(`insert into public.roster_change_log(entity_type,entity_id,action,before_value,after_value,changed_by)
        select 'staff_member', s.id,'updated', item - 'id',
          jsonb_build_object('event',item->>'event','supervisor_staff_id',s.responsible_staff_id,
            'manager_staff_id',s.effective_manager_staff_id,'reason',$2::text,
            'team_id',(select v.team_id from public.sellers v where v.staff_member_id=s.id order by v.id limit 1)), $3
        from jsonb_array_elements($1::jsonb) item join public.staff_members s on s.id=(item->>'id')::uuid
        where s.active and s.responsible_staff_id=$4`, [JSON.stringify(before), reason || null, actor, destination]);
      if (log.rowCount !== changed.length) throw stale();
    }
    await db.query('commit');
    return { count: changed.length };
  } catch (error) {
    await db.query('rollback').catch(() => undefined);
    throw error;
  }
}
