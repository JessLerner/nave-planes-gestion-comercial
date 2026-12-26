import type { ActivityEvent, ActivityRole, PresenceRow } from './activity';

export const descriptions:Record<ActivityEvent['action'],string> = {
  create:'Alta o nueva carga', update:'Modificación', deactivate:'Baja de personal',
  team_change:'Cambio de equipo', supervisor_change:'Cambio de supervisor',
  delete:'Eliminación administrativa', void:'Anulación', deposit_cancel:'Cancelación de seña',
  present:'Presentación', status_change:'Cambio de estado', permission_change:'Cambio de permisos',
  login:'Inicio de sesión', logout:'Cierre de sesión', sync:'Sincronización'
};
export const roleNames:Record<ActivityRole,string> = {
  admin:'Administración', direccion:'Dirección', gerente:'Gerencia', supervisor:'Supervisión',
  rrhh:'RR. HH.', vendedor:'Vendedor', system:'Automático'
};
export const stateNames = {online:'En línea',idle:'Inactivo',offline:'Desconectado'};
export const moduleNames:Record<ActivityEvent['module'],string> = {
  legajos:'Legajos', incorporaciones:'Incorporaciones', ventas:'Ventas', cantadas:'OP Cantadas', presentadas:'Presentadas',
  parte_diario:'Parte Diario', listas:'Listas de precios', permisos:'Permisos', cuentas:'Cuentas',
  sesion:'Sesión', fox:'FoxCRM', scoring:'Scoring', avisos:'Avisos de baja', anticipos:'Anticipos', recursos:'Recursos'
};
export type ActivityQuery = {
  view:'events'|'presence'; page:number; role?:ActivityRole; managerStaffId?:string; teamId?:string;
  userId?:string; action?:ActivityEvent['action']; module?:ActivityEvent['module'];
  from?:string; until?:string; search?:string; state?:PresenceRow['state'];
};
export type Option = {id:string; name:string};
export type ActivityPage = {
  options:{ users:Option[]; managers:Option[]; teams:Option[] };
  counts:Record<PresenceRow['state']|'events',number>;
  total:number; page:number; timestamp:string;
  events:Array<Pick<ActivityEvent,'occurredAt'|'action'|'module'|'changes'> & {
    name:string; role:ActivityRole|null; result:ActivityEvent['result']|null; manager:string|null; team:string|null;
  }>;
  people:Array<PresenceRow & {manager:string|null;team:string|null}>;
};
export const pageSize = 25;
