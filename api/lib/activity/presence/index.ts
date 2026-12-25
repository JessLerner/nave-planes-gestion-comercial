import type { PresenceRow } from '../../../../src/types/activity';

const OFFLINE = 180_000;
const IDLE = 300_000;

// Only the authentication adapter supplies these values. sessionId is the stable
// verified session identifier, never the access token or a browser-generated ID.
export type VerifiedSession = {
  sessionId: string;
  userId: string;
  startedAt: string;
  expiresAt: string | null;
};
export type SessionPresence = VerifiedSession & {
  lastSeenAt: string;
  lastActivityAt: string | null;
  revokedAt: string | null;
};

export interface PresenceStore {
  // Atomic upsert by session, bound to its original user. Recheck active session
  // inside the transaction, preserve revocation, take max of both timestamps.
  touchVerified(session: VerifiedSession, seenAt: string, activityAt: string | null): Promise<boolean>;
  // Called on confirmed logout/revocation, including before the first heartbeat.
  revoke(userId: string, sessionId: string, at: string): Promise<void>;
}

function timestamp(value: string) {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) throw new Error('Fecha de sesión inválida');
  return ms;
}

// Caller revalidates Auth on EVERY signal. The only client input is a boolean.
// A heartbeat alone never renews the session or counts as user interaction.
export async function recordPresence(store: PresenceStore, auth: VerifiedSession, signal: unknown) {
  const now = Date.now();
  if (!auth?.userId || !auth.sessionId || timestamp(auth.startedAt) > now ||
      (auth.expiresAt !== null && timestamp(auth.expiresAt) <= now)) return false;
  if (typeof signal !== 'boolean') throw new TypeError('Señal inválida');
  const at = new Date(now).toISOString();
  return store.touchVerified(auth, at, signal ? at : null);
}

type Member = Pick<PresenceRow, 'name' | 'userId' | 'role' | 'managerStaffId' | 'teamId'>;

// members comes from the effective Legajos projection scoped by the server:
// admin/direccion globally, gerente by own staff ID. Never pass request filters
// as the roster. Sessions must include current server-side revocation/expiry.
export function consolidatePresence(
  viewer: {role: PresenceRow["role"]; staffId: string | null},
  members: readonly Member[], sessions: readonly SessionPresence[], now = Date.now(),
): PresenceRow[] {
  const globalRead = viewer.role === 'admin' || viewer.role === 'direccion';
  const allowed = new Map(members.filter(m => globalRead ||
    (viewer.role === 'gerente' && !!viewer.staffId && m.managerStaffId === viewer.staffId)
  ).map(m => [m.userId, m]));
  const users = new Map<string, PresenceRow>();
  for (const s of sessions) {
    const member = allowed.get(s.userId);
    if (!member || member.role === 'system') continue;
    const start = timestamp(s.startedAt);
    const seen = timestamp(s.lastSeenAt);
    if (start > seen || seen > now) continue;
    const end = Math.min(seen + OFFLINE,
      s.revokedAt === null ? Infinity : timestamp(s.revokedAt),
      s.expiresAt === null ? Infinity : timestamp(s.expiresAt));
    const activity = s.lastActivityAt === null ? null : timestamp(s.lastActivityAt);
    const activeAt = activity !== null && activity >= start && activity <= Math.min(seen, end)
      ? activity : null;
    const live = now < end;
    const online = now - (activeAt ?? start) < IDLE;
    const previous = users.get(s.userId);
    const wasLive = previous && previous.state !== 'offline';
    if (wasLive && !live) continue;
    const last = activeAt === null ? null : new Date(activeAt).toISOString();
    if (previous && wasLive === live) {
      if (live) {
        // Earliest still-open session, most recent interaction across open sessions.
        if (start < timestamp(previous.startedAt!)) previous.startedAt = s.startedAt;
        if (online) previous.state = 'online';
        if (last && (!previous.lastActivityAt || timestamp(last) > timestamp(previous.lastActivityAt))) {
          previous.lastActivityAt = last;
        }
        continue;
      }
      if (end <= timestamp(previous.disconnectedAt!)) continue;
    }
    users.set(s.userId, {
      userId: member.userId, name: member.name, role: member.role,
      managerStaffId: member.managerStaffId, teamId: member.teamId,
      startedAt: s.startedAt, lastActivityAt: last,
      disconnectedAt: live ? null : new Date(end).toISOString(),
      state: !live ? 'offline' : online ? 'online' : 'idle',
    });
  }
  for (const member of allowed.values()) {
    if (member.role !== 'system' && !users.has(member.userId)) {
      users.set(member.userId, {...member, state:'offline', startedAt:null, lastActivityAt:null, disconnectedAt:null});
    }
  }
  return [...users.values()];
}
