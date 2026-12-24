import type { PoolClient } from 'pg';
import { actions, modules, roles, type ActivityChange, type ActivityEvent } from '../../../src/types/activity';

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Evento de actividad inválido');
}
function validId(value: unknown) {
  return typeof value === 'string' && uuid.test(value);
}
function sanitize({field,before,after}:ActivityChange) {
  check(['active','role','teamId','supervisorStaffId','status','price'].includes(field));
  for (const value of [before,after]) {
    if (value === null) continue;
    switch (field) {
      case 'active': check(typeof value==='boolean'); break;
      case 'role': check(roles.some(role=>role===value && role!=='system')); break;
      case 'status': check(typeof value==='string' &&
        ['pending','approved','rejected','cancelled','presented','active','inactive'].includes(value)); break;
      case 'price': check(typeof value==='number' && Number.isFinite(value) && value>=0); break;
      default: check(validId(value));
    }
  }
  return {field,before,after};
}

// Only call inside the authoritative mutation transaction. Never bind req.body.
// The caller resolves actor and affected scope server-side before changing the roster.
export async function recordActivity(tx:Pick<PoolClient,'query'>, event:ActivityEvent) {
  const {actor,module,action,result,eventId,occurredAt} = event;
  check(validId(eventId) && modules.includes(module) && actions.includes(action));
  check(typeof occurredAt==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(occurredAt)
    && Number.isFinite(Date.parse(occurredAt)));
  check(result==='success' || result==='failure');
  check(actor.kind==='human' ? validId(actor.userId) && roles.some(r=>r!=='system' && r===actor.role)
    : actor.kind==='system' && actor.role==='system');
  const user = actor.kind==='human' ? actor.userId : null;
  let manager = null, team = null, changes = null;
  if (action==='delete') {
    check(user && result==='success');
  } else {
    manager = event.scope.managerStaffId;
    team = event.scope.teamId;
    check((manager===null || validId(manager)) && (team===null || validId(team)));
    // Commercial history must never reconstruct a sale, even across earlier events.
    if (result==='success' && ['legajos','cuentas','permisos','listas'].includes(module) && event.changes) {
      check(Array.isArray(event.changes) && event.changes.length<=6);
      changes = JSON.stringify(event.changes.map(sanitize));
    }
  }
  const inserted = await tx.query(`
    insert into naveplan_private.activity_events
      (event_id, occurred_at, actor_id, actor_role, module, action, result, manager_staff_id, team_id, changes)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
    on conflict (event_id) do nothing`, [
      eventId,occurredAt,user,action==='delete'?null:actor.role,module,action,
      action==='delete'?null:result,manager,team,changes
    ]);
  return inserted.rowCount===1;
}
