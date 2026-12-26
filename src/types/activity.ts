export const modules = ['legajos','incorporaciones','ventas','cantadas','presentadas','parte_diario','listas','permisos','cuentas','sesion','fox','scoring','avisos','anticipos','recursos'] as const;
export const actions = ['create','update','deactivate','team_change','supervisor_change','delete','void','deposit_cancel','present','status_change','permission_change','login','logout','sync'] as const;
export const roles = ['admin','direccion','gerente','supervisor','rrhh','vendedor','system'] as const;
export type ActivityRole = typeof roles[number];
export type ActivityScope = { managerStaffId: string | null; teamId: string | null };
export type ActivityActor = { kind:'human'; userId:string; role:Exclude<ActivityRole,'system'> } | { kind:'system'; role:'system' };
export type ActivityChange = {
  field:'active'|'role'|'teamId'|'supervisorStaffId'|'status'|'price';
  before:string|number|boolean|null;
  after:string|number|boolean|null;
};
// Internal only. Stable mutation UUID from the authoritative source, never a sale ID.
export type ActivityEvent = {
  eventId:string; occurredAt:string; actor:ActivityActor; module:typeof modules[number];
} & (
  { action:'delete'; result:'success'; scope?:never; changes?:never } |
  { action:Exclude<typeof actions[number],'delete'>; result:'success'|'failure'; scope:ActivityScope; changes?:ActivityChange[] }
);
export const states = ['online','idle','offline'] as const;
export type PresenceRow = ActivityScope & {
  userId:string; name:string; role:ActivityRole; state:typeof states[number];
  startedAt:string|null; lastActivityAt:string|null; disconnectedAt:string|null;
};
export function canViewActivity(role:string) {
  return role==='admin' || role==='direccion' || role==='gerente';
}
