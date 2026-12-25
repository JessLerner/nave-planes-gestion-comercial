import { databasePool } from './lib/database';
import { recordPresence, type VerifiedSession } from './lib/activity/presence';
import { PostgresPresenceStore } from './lib/activity/presence/postgres';
import { verifySupabaseAccessToken } from './session';
import type { ApiRequest, ApiResponse } from './lib/http';

const pool=databasePool(process.env.POSTGRES_URL||process.env.DATABASE_URL||'');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

function tokenClaims(req:ApiRequest,userId:string):VerifiedSession|null {
  const header=req.headers?.authorization;
  const authorization=Array.isArray(header)?header[0]:header;
  const token=authorization?.startsWith('Bearer ')?authorization.slice(7):'';
  const part=token.split('.')[1];
  if (!part) return null;
  try {
    const base64=part.replace(/-/g,'+').replace(/_/g,'/');
    const payload=JSON.parse(atob(base64.padEnd(Math.ceil(base64.length/4)*4,'='))) as Record<string,unknown>;
    if (payload.sub!==userId||typeof payload.session_id!=='string'||!uuid.test(payload.session_id)||
        typeof payload.iat!=='number'||typeof payload.exp!=='number'||payload.exp<=payload.iat) return null;
    return {userId,sessionId:payload.session_id,startedAt:new Date(payload.iat*1000).toISOString(),
      expiresAt:new Date(payload.exp*1000).toISOString()};
  } catch { return null; }
}

async function eligible(userId:string) {
  const row=(await pool.query<{role:string;staff_member_id:string|null;active_mapping:boolean}>(`
    select p.role,p.staff_member_id,
      exists(select 1 from public.staff_members s join public.hr_roles r on r.id=s.role_id
        where s.id=p.staff_member_id and s.active and r.active and r.app_role_mapping=p.role) active_mapping
    from public.profiles p where p.id=$1
  `,[userId])).rows[0];
  return !!row&&(['admin','direccion'].includes(row.role)&&row.staff_member_id===null||
    !!row.staff_member_id&&row.active_mapping);
}

export default async function handler(req:ApiRequest,res:ApiResponse) {
  if (req.method!=='POST') return res.status(405).json({success:false});
  try {
    const identity=await verifySupabaseAccessToken(req);
    if (!identity) return res.status(401).json({success:false});
    const session=tokenClaims(req,identity.id);
    if (!session||!(await eligible(identity.id))) return res.status(403).json({success:false});
    const body=req.body&&typeof req.body==='object'?req.body as Record<string,unknown>:{};
    const store=new PostgresPresenceStore(pool);
    if (body.logout===true&&Object.keys(body).length===1) {
      await store.revoke(session.userId,session.sessionId,new Date().toISOString());
      return res.status(200).json({success:true});
    }
    if (Object.keys(body).length!==1||typeof body.active!=='boolean') return res.status(400).json({success:false});
    const accepted=await recordPresence(store,session,body.active);
    return accepted?res.status(200).json({success:true}):res.status(401).json({success:false});
  } catch {
    return res.status(503).json({success:false});
  }
}
