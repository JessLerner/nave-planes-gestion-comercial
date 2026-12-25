import type { Pool, PoolClient } from 'pg';
import type { PresenceStore, VerifiedSession } from './index';

type QueryClient = Pick<Pool | PoolClient,'query'>;

export class PostgresPresenceStore implements PresenceStore {
  constructor(private readonly db:QueryClient) {}

  async touchVerified(session:VerifiedSession, seenAt:string, activityAt:string|null) {
    const result=await this.db.query(`
      insert into naveplan_private.activity_presence_sessions
        (session_id,user_id,started_at,expires_at,last_seen_at,last_activity_at)
      values ($1,$2,$3,$4,$5,$6)
      on conflict (session_id) do update set
        started_at=least(activity_presence_sessions.started_at,excluded.started_at),
        expires_at=excluded.expires_at,
        last_seen_at=greatest(activity_presence_sessions.last_seen_at,excluded.last_seen_at),
        last_activity_at=case when excluded.last_activity_at is null
          then activity_presence_sessions.last_activity_at
          else greatest(coalesce(activity_presence_sessions.last_activity_at,excluded.last_activity_at),
                        excluded.last_activity_at) end
      where activity_presence_sessions.user_id=excluded.user_id
        and activity_presence_sessions.revoked_at is null
        and (activity_presence_sessions.expires_at is null or activity_presence_sessions.expires_at>excluded.last_seen_at)
    `,[session.sessionId,session.userId,session.startedAt,session.expiresAt,seenAt,activityAt]);
    return result.rowCount===1;
  }

  async revoke(userId:string, sessionId:string, at:string) {
    await this.db.query(`
      insert into naveplan_private.activity_presence_sessions
        (session_id,user_id,started_at,last_seen_at,revoked_at)
      values ($1,$2,$3,$3,$3)
      on conflict (session_id) do update set
        revoked_at=coalesce(activity_presence_sessions.revoked_at,excluded.revoked_at),
        last_seen_at=greatest(activity_presence_sessions.last_seen_at,excluded.last_seen_at)
      where activity_presence_sessions.user_id=excluded.user_id
    `,[sessionId,userId,at]);
  }
}
