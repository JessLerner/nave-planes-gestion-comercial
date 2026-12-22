import { useEffect, useState, useSyncExternalStore } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { directorySync } from './directorySync';

type Entry = { id: string; full_name: string; responsible_name?: string; effective_manager_name?: string };
const reads = new Map<string, Promise<Entry[]>>();
function list(token: string) {
  const existing = reads.get(token);
  if (existing) return existing;
  const request = fetch('/api/resources-directory?view=active-picker', {
    cache: 'no-store', headers: { Authorization: 'Bearer ' + token },
  }).then(async response => {
    const payload = await response.json();
    if (!response.ok || !payload.success) throw Error('No se pudo consultar el personal.');
    return payload.data.rows as Entry[];
  }).finally(() => { if (reads.get(token) === request) reads.delete(token); });
  reads.set(token, request);
  return request;
}

export function useActiveStaff() {
  const {session, user} = useAuth();
  const token = session?.access_token;
  const scope = JSON.stringify([session?.user?.id ?? user?.id, user?.role, user?.team_id, user?.staff_member_id, user?.capabilities]);
  const sync = directorySync(scope);
  const snapshot = useSyncExternalStore(sync.subscribe, sync.snapshot);
  const [result, setResult] = useState<{scope:string; rows:Entry[]; error?:string}>();
  useEffect(() => {
    if (!token) return;
    let generation = 0;
    const load = () => {
      const current = ++generation;
      void list(token).then(rows => {
        if (current === generation) setResult({scope, rows});
      }).catch(() => {
        if (current === generation) setResult({scope, rows:[], error:'No se pudo consultar el personal.'});
      });
    };
    const refresh = () => {
      // All mounted selectors share the new read, never a request started before the commit.
      reads.delete(token);
      queueMicrotask(() => { if (generation) load(); });
    };
    load();
    window.addEventListener('naveplan:roster-updated', refresh);
    return () => { generation = 0; window.removeEventListener('naveplan:roster-updated', refresh); };
  }, [token, scope]);
  const entries = result?.scope === scope ? result.rows : [];
  return { rows: entries.filter(item => snapshot.changes.get(item.id)?.row.active !== false),
    error: result?.scope === scope ? result.error : undefined, sync, snapshot };
}
