import type { PoolClient } from 'pg';
import { recordActivity } from './activity/record';
import { staffStatus } from './activity/sources/confirmed';
import type { ActivityRole } from '../../src/types/activity';

export async function deactivateStaff(database: Pick<PoolClient,'query'>, id: string, user: string, date: string, reason: string) {
  const resource = await database.query<{ responsible_staff_id: string | null; effective_manager_staff_id: string | null }>('select responsible_staff_id,effective_manager_staff_id from public.staff_members where id=$1 and active=true for update', [id]);
  if (!resource.rowCount) throw new Error('El recurso no existe o ya está inactivo.');
  const linkedProfile = await database.query('select 1 from public.profiles where staff_member_id=$1 limit 1', [id]);
  if (linkedProfile.rowCount) throw new Error('Este recurso tiene una cuenta de acceso. Revocá o reasigná su acceso antes de ejecutar la baja.');
  // La reconstrucción inmediata o diferida conserva la fecha existente y
  // usa current_date si falta. Registrar la fecha efectiva en la misma transacción.
  await database.query('update public.sellers set termination_date=$2::date where staff_member_id=$1 and active=true', [id, date]);
  await database.query(`update public.staff_members set active=false,deactivated_at=$2::date,deactivation_type='termination',deactivation_reason=$3,updated_at=now() where id=$1`, [id, date, reason]);
  const actor=(await database.query<{role:ActivityRole}>(`select role::text as role from public.profiles where id=$1`,[user])).rows[0];
  if(!actor) throw new Error('No se pudo verificar al responsable de la baja.');
  const event=(await database.query<{id:string;occurred_at:string}>(
    `insert into public.staff_status_events(staff_member_id,event_type,reason,supervisor_staff_id,manager_staff_id,created_by,occurred_at)
     values($1,'termination',$2,$3,$4,$5,$6::date)
     returning id,to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as occurred_at`,
    [id, reason, resource.rows[0].responsible_staff_id, resource.rows[0].effective_manager_staff_id, user, date])).rows[0];
  const activity=staffStatus({id:event.id,occurredAt:event.occurred_at,
    actor:{kind:'human',userId:user,role:actor.role as Exclude<ActivityRole,'system'>},actorId:user,eventType:'termination',
    managerStaffId:resource.rows[0].effective_manager_staff_id});
  if(activity) await recordActivity(database,activity);
}
