import { databasePool } from './lib/database';
import { readActivity, type LoadPresence } from './lib/activity/read';
import { consolidatePresence, type SessionPresence } from './lib/activity/presence';
import type { ApiRequest, ApiResponse } from './lib/http';

const pool=databasePool(process.env.POSTGRES_URL||process.env.DATABASE_URL||'');
const iso=(value:Date|string|null)=>value===null?null:new Date(value).toISOString();

const loadPresence:LoadPresence=async(tx,viewer,identities,now)=>{
  if (!identities.length) return [];
  const rows=(await tx.query<{
    user_id:string;session_id:string;started_at:Date|string;expires_at:Date|string|null;
    last_seen_at:Date|string;last_activity_at:Date|string|null;revoked_at:Date|string|null;
  }>(`
    select user_id,session_id,started_at,expires_at,last_seen_at,last_activity_at,revoked_at
    from naveplan_private.activity_presence_sessions
    where user_id=any($1::uuid[])
  `,[identities.map(identity=>identity.userId)])).rows;
  const sessions:SessionPresence[]=rows.map(row=>({
    userId:row.user_id,sessionId:row.session_id,startedAt:iso(row.started_at)!,
    expiresAt:iso(row.expires_at),lastSeenAt:iso(row.last_seen_at)!,
    lastActivityAt:iso(row.last_activity_at),revokedAt:iso(row.revoked_at),
  }));
  return consolidatePresence(viewer,identities,sessions,Date.parse(now));
};

export default async function handler(req:ApiRequest,res:ApiResponse) {
  const result=await readActivity(req,pool,loadPresence);
  return res.status(result.status).json(result.status===200?{success:true,data:result.data}:{success:false});
}
