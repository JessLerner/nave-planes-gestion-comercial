import { databasePool } from './lib/database';
import { recordActivity } from './lib/activity/record';
import { accountAudit } from './lib/activity/sources/confirmed';
import type { ActivityRole } from '../src/types/activity';
import { ADMINISTRATIVE_CAPABILITIES, type AdministrativeCapability } from '../src/security/accessCapabilities';
import { trustedInvitationRedirect } from './lib/trusted-public-app-url';

type Req={method?:string;headers?:Record<string,string|string[]|undefined>;body?:Record<string,unknown>};
type Res={status:(n:number)=>Res;json:(x:unknown)=>Res};
import { canInviteRole, type AccountRole as Role } from '../src/security/accountRoles';
type Capability=AdministrativeCapability;
const pool=databasePool(process.env.POSTGRES_URL||process.env.DATABASE_URL||'');
const capabilities=new Set<Capability>(ADMINISTRATIVE_CAPABILITIES);
const text=(value:unknown)=>String(value??'').trim();
const isEmail=(value:string)=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const authHeaders=(serviceKey:string)=>({Authorization:`Bearer ${serviceKey}`,apikey:serviceKey,'Content-Type':'application/json'});

async function identity(req:Req){const raw=req.headers?.authorization;const token=Array.isArray(raw)?raw[0]:raw;if(!token?.startsWith('Bearer ')||!process.env.SUPABASE_URL||!process.env.SUPABASE_ANON_KEY)return null;const response=await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`,{headers:{Authorization:token,apikey:process.env.SUPABASE_ANON_KEY}});return response.ok?((await response.json()as{id?:string}).id||null):null;}
function requestCapabilities(value:unknown){if(!Array.isArray(value))return[];return [...new Set(value.filter((item):item is Capability=>typeof item==='string'&&capabilities.has(item as Capability)))];}

export default async function handler(req:Req,res:Res){
  const actorId=await identity(req);if(!actorId)return res.status(401).json({success:false,message:'Sesión no válida.'});
  const db=await pool.connect();
  try{
    const actor=(await db.query<{role:Role;staff_member_id:string|null;active_manager:boolean}>(`select profile.role,profile.staff_member_id,exists(select 1 from public.staff_members staff join public.hr_roles role on role.id=staff.role_id where staff.id=profile.staff_member_id and staff.active and role.app_role_mapping='gerente'::public.app_role) as active_manager from public.profiles profile where profile.id=$1`,[actorId])).rows[0];
    if(!actor)return res.status(403).json({success:false,message:'No tenés perfil operativo para gestionar cuentas.'});
    const isGlobalAdmin=actor.role==='admin'||actor.role==='direccion'; const isHr=actor.role==='rrhh'; const isManager=actor.role==='gerente'&&!!actor.staff_member_id&&actor.active_manager;
    if(!isGlobalAdmin&&!isHr&&!isManager)return res.status(403).json({success:false,message:'Sólo Dirección, Administración General, Gerencia o RR. HH. pueden gestionar cuentas.'});
    // Gerencia follows the effective hierarchy from Legajos.  Do not fall back
    // to responsible_staff_id: a transfer or manual manager exception must
    // immediately remove account-management access from the former manager.
    const scopeSql=isManager?`and staff.effective_manager_staff_id=$1`:'';
    const scopeValues=isManager?[actor.staff_member_id!]:[];
    if(req.method==='GET'){
      const [staff,accounts]=await Promise.all([
        db.query(`select staff.id,staff.full_name,hr_role.app_role_mapping from public.staff_members staff join public.hr_roles hr_role on hr_role.id=staff.role_id left join public.profiles profile on profile.staff_member_id=staff.id where staff.active and hr_role.active and not hr_role.creates_seller_record and hr_role.app_role_mapping is not null and profile.id is null ${scopeSql} order by staff.full_name`,scopeValues),
        db.query(`select profile.id,profile.full_name,profile.role,profile.staff_member_id,exists(select 1 from naveplan_private.platform_owner o where o.profile_id=profile.id) as is_platform_owner,auth.email,auth.email_confirmed_at is not null as email_verified,auth.invited_at is not null and auth.email_confirmed_at is null as invitation_pending,coalesce(array_agg(permission.capability order by permission.capability) filter(where permission.capability is not null),'{}') capabilities from public.profiles profile left join auth.users auth on auth.id=profile.id left join public.profile_access_permissions permission on permission.profile_id=profile.id where 1=1 ${isManager?`and profile.staff_member_id in (select staff.id from public.staff_members staff where staff.active and staff.effective_manager_staff_id=$1)`:''} group by profile.id,profile.full_name,profile.role,profile.staff_member_id,auth.email,auth.email_confirmed_at,auth.invited_at order by profile.full_name`,scopeValues),
      ]);
      return res.status(200).json({success:true,data:{eligible_staff:staff.rows.filter(row=>canInviteRole(actor.role,row.app_role_mapping)),accounts:accounts.rows,capabilities:[...capabilities],can_grant_capabilities:isGlobalAdmin}});
    }
    if(req.method!=='POST')return res.status(405).json({success:false,message:'Método no permitido.'});
    const action=text(req.body?.action),email=text(req.body?.email).toLowerCase(),staffId=text(req.body?.staff_member_id),role=text(req.body?.role) as Role,grants=requestCapabilities(req.body?.capabilities);
    const serviceKey=process.env.SUPABASE_SERVICE_ROLE_KEY;
    const redirectTo=trustedInvitationRedirect(process.env.PUBLIC_APP_URL);
    if(!redirectTo)return res.status(503).json({success:false,message:'La URL pública segura de invitaciones no está configurada.'});
    if(action==='resend_pending_invitation'||action==='change_pending_invitation_email'){
      const profileId=text(req.body?.profile_id);
      if(!profileId)return res.status(400).json({success:false,message:'Seleccioná la invitación pendiente.'});
      if(!serviceKey)return res.status(503).json({success:false,message:'La invitación segura no está configurada todavía.'});
      const pendingScopeSql=isManager?`and profile.staff_member_id in (select staff.id from public.staff_members staff where staff.active and staff.effective_manager_staff_id=$2)`:'';
      const account=(await db.query<{id:string;full_name:string;role:Role;staff_member_id:string;email:string;email_verified:boolean;invitation_pending:boolean}>(`select profile.id,profile.full_name,profile.role,profile.staff_member_id,auth.email,auth.email_confirmed_at is not null as email_verified,auth.invited_at is not null and auth.email_confirmed_at is null as invitation_pending from public.profiles profile join auth.users auth on auth.id=profile.id join public.staff_members staff on staff.id=profile.staff_member_id and staff.active join public.hr_roles job on job.id=staff.role_id and job.active and not job.creates_seller_record and job.app_role_mapping=profile.role where profile.id=$1 ${pendingScopeSql}`,[profileId,...scopeValues])).rows[0];
      if(!account||!account.invitation_pending||account.email_verified)return res.status(409).json({success:false,message:'Sólo se pueden gestionar invitaciones pendientes de verificación.'});
      if(!canInviteRole(actor.role,account.role))return res.status(403).json({success:false,message:'Perfil no autorizado para gestionar esta invitación.'});
      const nextEmail=action==='change_pending_invitation_email'?email:account.email;
      if(!isEmail(nextEmail))return res.status(400).json({success:false,message:'Indicá un correo válido.'});
      if(action==='change_pending_invitation_email'&&nextEmail===account.email)return res.status(400).json({success:false,message:'Indicá un correo distinto para reemplazar la invitación.'});
      if(nextEmail!==account.email){
        const updated=await fetch(`${process.env.SUPABASE_URL}/auth/v1/admin/users/${account.id}`,{method:'PUT',headers:authHeaders(serviceKey),body:JSON.stringify({email:nextEmail})});
        if(!updated.ok){const payload=await updated.json().catch(()=>({}));return res.status(400).json({success:false,message:(payload as {msg?:string;message?:string}).msg||(payload as {message?:string}).message||'No se pudo cambiar el correo de la invitación.'});}
      }
      const invited=await fetch(`${process.env.SUPABASE_URL}/auth/v1/invite`,{method:'POST',headers:authHeaders(serviceKey),body:JSON.stringify({email:nextEmail,data:{full_name:account.full_name},redirect_to:redirectTo})});
      if(!invited.ok){
        if(nextEmail!==account.email)await fetch(`${process.env.SUPABASE_URL}/auth/v1/admin/users/${account.id}`,{method:'PUT',headers:authHeaders(serviceKey),body:JSON.stringify({email:account.email})}).catch(()=>undefined);
        const payload=await invited.json().catch(()=>({}));return res.status(400).json({success:false,message:(payload as {msg?:string;message?:string}).msg||(payload as {message?:string}).message||'No se pudo reenviar la invitación.'});
      }
      await db.query('begin');
      const audit=(await db.query<{id:string;occurred_at:string;action:string}>(`insert into public.access_account_audit(action,actor_id,target_profile_id,target_staff_member_id,target_role,target_email,capabilities) values($1,$2,$3,$4,$5::public.app_role,$6,'{}') returning id,to_char(occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as occurred_at,action`,[action==='change_pending_invitation_email'?'pending_invitation_email_changed':'invitation_resent',actorId,account.id,account.staff_member_id,account.role,nextEmail])).rows[0];
      const activity=accountAudit({id:audit.id,occurredAt:audit.occurred_at,actor:{kind:'human',userId:actorId,role:actor.role as Exclude<ActivityRole,'system'>},actorId,action:audit.action});
      if(activity) await recordActivity(db,activity);
      await db.query('commit');
      return res.status(200).json({success:true,data:{id:account.id,email:nextEmail}});
    }
    if(!isEmail(email)||!staffId)return res.status(400).json({success:false,message:'Completá correo, recurso y perfil de acceso válidos.'});
    if(!canInviteRole(actor.role,role))return res.status(403).json({success:false,message:'Perfil no autorizado para esta invitación.'});
    if(!isGlobalAdmin&&grants.length)return res.status(403).json({success:false,message:'Sólo Dirección o Administración General pueden asignar permisos administrativos.'});
    if(role!=='administrativo'&&grants.length)return res.status(400).json({success:false,message:'Los permisos granulares sólo corresponden a cuentas administrativas.'});
    if(!serviceKey)return res.status(503).json({success:false,message:'La invitación segura no está configurada todavía.'});
    await db.query('begin');
    // Serialize requests for the same email, including invitations to different Legajos.
    await db.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[email]);
    const target=(await db.query<{id:string;full_name:string;app_role_mapping:Role}>(`select staff.id,staff.full_name,hr_role.app_role_mapping from public.staff_members staff join public.hr_roles hr_role on hr_role.id=staff.role_id where staff.id=$1 and staff.active and hr_role.active and not hr_role.creates_seller_record and hr_role.app_role_mapping=$2::public.app_role ${isManager?'and staff.effective_manager_staff_id=$3':''} for update of staff,hr_role`,[staffId,role,...scopeValues])).rows[0];
    if(!target){await db.query('rollback');return res.status(403).json({success:false,message:'El recurso no está activo, no coincide con su perfil de acceso configurado o queda fuera de tu alcance.'});}
    if((await db.query('select 1 from public.profiles where staff_member_id=$1',[staffId])).rowCount || (await db.query('select 1 from auth.users where lower(email)=$1',[email])).rowCount){await db.query('rollback');return res.status(409).json({success:false,message:'El recurso o el correo ya tiene una cuenta.'});}
    const invited=await fetch(`${process.env.SUPABASE_URL}/auth/v1/invite`,{method:'POST',headers:authHeaders(serviceKey),body:JSON.stringify({email,data:{full_name:target.full_name},redirect_to:redirectTo})});
    const payload=await invited.json() as{id?:string;msg?:string;message?:string};if(!invited.ok||!payload.id){await db.query('rollback');return res.status(400).json({success:false,message:payload.msg||payload.message||'No se pudo emitir la invitación.'});}
    try{
      await db.query('insert into public.profiles(id,full_name,role,staff_member_id) values($1,$2,$3::public.app_role,$4)',[payload.id,target.full_name,role,staffId]);
      for(const capability of grants)await db.query('insert into public.profile_access_permissions(profile_id,capability,granted_by) values($1,$2,$3)',[payload.id,capability,actorId]);
      const audit=(await db.query<{id:string;occurred_at:string;action:string}>(`insert into public.access_account_audit(action,actor_id,target_profile_id,target_staff_member_id,target_role,target_email,capabilities) values('invited',$1,$2,$3,$4::public.app_role,$5,$6) returning id,to_char(occurred_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as occurred_at,action`,[actorId,payload.id,staffId,role,email,grants])).rows[0];
      const activity=accountAudit({id:audit.id,occurredAt:audit.occurred_at,actor:{kind:'human',userId:actorId,role:actor.role as Exclude<ActivityRole,'system'>},actorId,action:audit.action});
      if(activity) await recordActivity(db,activity);
      await db.query('commit');
    }catch(error){await db.query('rollback').catch(()=>undefined);await fetch(`${process.env.SUPABASE_URL}/auth/v1/admin/users/${payload.id}`,{method:'DELETE',headers:{Authorization:`Bearer ${serviceKey}`,apikey:serviceKey}}).catch(()=>undefined);throw error;}
    return res.status(201).json({success:true,data:{id:payload.id,email,full_name:target.full_name,role,capabilities:grants}});
  }catch(error){await db.query('rollback').catch(()=>undefined);return res.status(400).json({success:false,message:error instanceof Error?error.message:'No se pudo gestionar la cuenta.'});}finally{db.release();}
}
