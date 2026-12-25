import type { ActivityActor, ActivityChange, ActivityEvent, ActivityScope } from '../../../../src/types/activity';

// Internal server projections only. Producers authorize. A6 owns persistence and uniqueness.
type Human = Extract<ActivityActor, {kind:'human'}>;
type Receipt = { id:string; occurredAt:string; actor:Human; actorId:string };
type Unit = { managerStaffId:string|null; supervisorStaffId:string|null; teamId:string|null };
type Mutation = Exclude<ActivityEvent['action'],'delete'>;
const uuid = (id:unknown): id is string => typeof id === 'string' &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id);
const optionalId = (id:unknown) => id === null || uuid(id);
const globalOnly = (): ActivityScope => ({ managerStaffId:null, teamId:null });

function utc(value:string) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function receipt(source: Receipt) {
  const {id,occurredAt,actor,actorId} = source;
  if (!uuid(id) || !uuid(actorId) || actor?.kind !== 'human' || actor.userId !== actorId ||
      !['admin','direccion','gerente','supervisor','rrhh','vendedor'].includes(actor.role) ||
      !utc(occurredAt)) return null;
  const human: Human = {kind:'human',userId:actorId,role:actor.role};
  return {eventId:id, occurredAt, actor:human};
}

function humanEvent(source:Receipt, module:ActivityEvent['module'], action:Mutation,
  scope:ActivityScope, changes:ActivityChange[] = []): ActivityEvent|null {
  const base = receipt(source);
  if (!base || !optionalId(scope.managerStaffId) || !optionalId(scope.teamId)) return null;
  return {...base,module,action,result:'success',
    scope:{managerStaffId:scope.managerStaffId,teamId:scope.teamId},
    ...(changes.length ? {changes} : {})};
}

// Only the first committed full report. Absence of autoDay alone never establishes manual origin.
export function foxImport(source: Receipt & {
  status:string; via:string; storedRows:number; repeated:boolean; alreadyCovered:boolean;
  origin:'manual'|'automatic'|'unknown'; autoDay:string|null;
}): ActivityEvent|null {
  if (!['admin','direccion'].includes(source.actor?.role) ||
      source.status !== 'completed' || source.via !== 'full_report' || source.repeated !== false ||
      source.alreadyCovered !== false || !Number.isSafeInteger(source.storedRows) || source.storedRows < 1) return null;
  if (source.origin === 'manual' && source.autoDay === null)
    return humanEvent(source,'fox','sync',globalOnly());
  if (source.origin !== 'automatic' || !source.autoDay || !receipt(source)) return null;
  const art = new Date(Date.parse(source.occurredAt) - 3 * 3600000).toISOString();
  if (source.autoDay !== art.slice(0,10) || art.slice(11,13) < '08') return null;
  return {eventId:source.id,occurredAt:source.occurredAt,actor:{kind:'system',role:'system'},
    module:'fox',action:'sync',result:'success',scope:globalOnly()};
}

// roster_change_log. A cross-management transfer must not leak the other hierarchy.
export function rosterChange(source:Receipt & {
  entityType:'staff_member'; action:'created'|'updated'; before:Unit|null; after:Unit;
}): ActivityEvent|null {
  const {before,after} = source;
  if (source.entityType !== 'staff_member' || !after || !optionalId(after.supervisorStaffId) ||
      !optionalId(after.managerStaffId) || !optionalId(after.teamId)) return null;
  if (source.action === 'created' && before === null) return humanEvent(source,'legajos','create',after);
  if (source.action !== 'updated' || !before || !optionalId(before.managerStaffId) ||
      !optionalId(before.teamId) || !optionalId(before.supervisorStaffId)) return null;
  const changes:ActivityChange[] = [];
  for (const field of ['teamId','supervisorStaffId'] as const) {
    if (before[field] !== after[field]) changes.push({field,before:before[field],after:after[field]});
  }
  const action = before.teamId !== after.teamId ? 'team_change'
    : before.supervisorStaffId !== after.supervisorStaffId ? 'supervisor_change' : 'update';
  const scope = before.managerStaffId === after.managerStaffId && after.managerStaffId ? after : globalOnly();
  return humanEvent(source,'legajos',action,scope,changes);
}

// occurredAt is the confirmed action time, not a retroactive termination date.
export function staffStatus(source:Receipt & {
  eventType:'termination'|'administrative_correction'; managerStaffId:string|null;
}): ActivityEvent|null {
  if (source.eventType !== 'termination' && source.eventType !== 'administrative_correction') return null;
  return humanEvent(source,'legajos',source.eventType === 'termination' ? 'deactivate' : 'update',
    {managerStaffId:source.managerStaffId,teamId:null});
}

export function accountAudit(source:Receipt & {action:string}): ActivityEvent|null {
  switch (source.action) {
    case 'invited': return humanEvent(source,'cuentas','create',globalOnly());
    case 'invitation_resent':
    case 'pending_invitation_email_changed': return humanEvent(source,'cuentas','update',globalOnly());
    case 'permissions_updated': return humanEvent(source,'permisos','permission_change',globalOnly());
    default: return null;
  }
}
export function staffNoticeDecision(source:Receipt & {
  decision:'OBSERVADO'|'CONFIRMADO'|'CANCELADO';
}): ActivityEvent|null {
  if (!['OBSERVADO','CONFIRMADO','CANCELADO'].includes(source.decision)) return null;
  return humanEvent(source,'avisos','status_change',globalOnly());
}

// Price jobs are executed by the synchronization service. requested_by may be a fallback
// administrator and is never proof of human authorship. One terminal result per job.
export function priceJob(source: {
  id:string; finishedAt:string; state:string;
}): ActivityEvent|null {
  if (!uuid(source.id) || !utc(source.finishedAt) ||
      (source.state !== 'success' && source.state !== 'error')) return null;
  return {eventId:source.id,occurredAt:source.finishedAt,actor:{kind:'system',role:'system'},
    module:'listas',action:'sync',result:source.state === 'success' ? 'success' : 'failure',scope:globalOnly()};
}

// Version inserted in the successful brand savepoint. No event for unchanged tabs.
export function pricePublication(source: {
  id:string; publishedAt:string; status:string; outcome:string;
}): ActivityEvent|null {
  if (!uuid(source.id) || !utc(source.publishedAt) ||
      source.status !== 'published_to_managers' || source.outcome !== 'published') return null;
  return {eventId:source.id,occurredAt:source.publishedAt,actor:{kind:'system',role:'system'},
    module:'listas',action:'update',result:'success',scope:globalOnly()};
}

// DEV supplies the mutation receipt, never the deleted record or its identifier.
export function administrativeDeletion(source:Receipt & {
  module:'ventas'|'cantadas'|'presentadas'|'parte_diario'; deleted:boolean;
}): ActivityEvent|null {
  if (source.deleted !== true || !['admin','direccion'].includes(source.actor?.role) ||
      !['ventas','cantadas','presentadas','parte_diario'].includes(source.module)) return null;
  const base = receipt(source);
  return base && {...base,module:source.module,action:'delete',result:'success'};
}
