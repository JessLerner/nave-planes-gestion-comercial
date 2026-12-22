export type DirectoryRow = {
  id: string; full_name: string; dni?: string; legajo?: string; is_coaching: boolean;
  is_freelance: boolean; active: boolean; role_name?: string; responsible_name?: string;
  roster_incomplete_reason?: string | null; roster_sells_in_own_team?: boolean;
  effective_manager_staff_id?: string; effective_manager_name?: string; effective_manager_source?: 'inherited' | 'manual';
  area_id?: string; role_id?: string; responsible_staff_id?: string; employment_type?: string; team_id?: string; team_name?: string; administrative_status?: 'coaching' | 'alta_definitiva' | null;
};
export type Directory = {
  rows: DirectoryRow[]; total: number; areas: { id: string; name: string }[];
  teams: { supervisor_staff_id?: string; id: string; name: string }[]; roles: { id: string; name: string; area_id: string; creates_seller_record?: boolean; app_role_mapping?: string | null }[];
  responsibles: { id: string; full_name: string; app_role_mapping?: string | null; area_id?: string }[]; managers: { id: string; full_name: string }[];
};

type Filters = { status: string; q: string; team: string; area: string; administrativeStatus: string };
type Change = { row: DirectoryRow; pending: boolean };
type Snapshot = {
  changes: Map<string, Change>;
  errors: Map<string, string>;
  confirmed: number;
  revision: number;
  refresh: number;
  imports: { label:string; hires:number } | null;
};
const normalize = (s: string) => s.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function matches(row: DirectoryRow, filters: Filters, data: Directory) {
  const { status, q, area, team, administrativeStatus } = filters;
  if (status === 'active' && (!row.active || row.roster_incomplete_reason)) return false;
  if (status === 'inactive' && row.active) return false;
  if (status === 'incomplete' && (!row.active || !row.roster_incomplete_reason)) return false;
  if (area && row.area_id && area !== row.area_id) return false;
  if (team && team !== row.team_id && !data.teams.some(t => t.id === team && t.supervisor_staff_id === row.id)) return false;
  if (administrativeStatus && administrativeStatus !== (row.administrative_status ?? 'pending_classification')) return false;
  return [row.full_name, row.dni, row.legajo].some(value => normalize(value || '').includes(normalize(q)));
}

// Never add a row outside the server-authorized page. Keep its original position for rollback.
export function projectDirectory(data: Directory | undefined, changes: Snapshot['changes'], filters: Filters) {
  if (!data || !changes.size) return data;
  const rows = data.rows.flatMap(row => {
    const change = changes.get(row.id);
    if (!change) return [row];
    return matches(change.row, filters, data) ? [change.row] : [];
  });
  const eligible = (item: {id:string}) => changes.get(item.id)?.row.active !== false;
  return { ...data, rows, total: Math.max(0, data.total - (data.rows.length - rows.length)),
    responsibles: data.responsibles.filter(eligible), managers: data.managers.filter(eligible) };
}

let writes = 0;
function warn(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = true;
}
export async function protectWrite<T>(send: () => Promise<T>) {
  if (++writes === 1) window.addEventListener('beforeunload', warn);
  try { return await send(); }
  finally { if (!--writes) window.removeEventListener('beforeunload', warn); }
}

// Only the session's outstanding work survives a React route change. Never persist staff data in storage.
export function createDirectorySync() {
  let state: Snapshot = { changes: new Map(), errors: new Map(), confirmed: 0, revision: 0, refresh: 0, imports:null };
  const listeners = new Set<() => void>();
  const emit = (patch: Partial<Snapshot>) => {
    state = { ...state, ...patch };
    listeners.forEach(listener => listener());
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let changed = false;
  const pending = () => !!state.imports || Array.from(state.changes.values()).some(change => change.pending);
  function reconcile() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (pending()) return;
      if (changed) window.dispatchEvent(new Event('naveplan:roster-updated'));
      changed = false;
      emit({ refresh: state.refresh + 1 });
      if (!listeners.size) emit({ changes: new Map(), confirmed: 0 });
    }, 180);
  }
  return {
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    acknowledge(revision: number, rows: DirectoryRow[]) {
      if (state.revision !== revision || pending() || !state.changes.size) return;
      const remaining = new Map(state.changes);
      for (const [id, change] of state.changes) {
        const fresh = rows.find(row => row.id === id);
        if (!fresh || fresh.active === change.row.active) remaining.delete(id);
      }
      emit({ changes: remaining });
    },
    clearErrors() { emit({ errors: new Map(), confirmed: 0 }); },
    beginImport(label:string, hires:number) {
      if (pending()) throw Error('Esperá a que termine la sincronización antes de importar.');
      emit({imports:{label,hires}});
      return (success:boolean) => {
        changed = true;
        const errors = new Map(state.errors);
        if (!success) errors.set('import', 'Guardado sin confirmar. Revisá la nómina antes de repetir.');
        else errors.delete('import');
        emit({imports:null, errors, revision:state.revision+1});
        reconcile();
      };
    },
    reserve(rows: DirectoryRow[]) {
      if (state.imports || rows.some(row => state.changes.get(row.id)?.pending)) throw Error('Hay legajos sincronizándose en esta selección.');
      const previous = state.changes;
      const next = new Map(previous);
      for (const row of rows) next.set(row.id, {row, pending:true});
      emit({changes:next});
      return (ok:boolean) => {
        const changes = new Map(state.changes);
        for (const row of rows) {
          const before = previous.get(row.id);
          if (ok) changes.set(row.id, {row, pending:false});
          else if (before) changes.set(row.id, before);
          else changes.delete(row.id);
        }
        changed = true;
        emit({changes, revision:state.revision+1, confirmed:state.confirmed+(ok ? rows.length : 0)});
        reconcile();
      };
    },
    async save(row: DirectoryRow, body: object, token: string) {
      const id = row.id;
      const previous = state.changes.get(id);
      if (state.imports || previous?.pending) return;
      const errors = new Map(state.errors);
      errors.delete(id);
      emit({ changes: new Map(state.changes).set(id, { row, pending: true }), errors });
      let error = '';
      try {
        const {result, payload} = await protectWrite(async () => {
          const result = await fetch('/api/resource-update', {
            method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify(body), keepalive: true,
          });
          return { result, payload: await result.json() };
        });
        if (!result.ok || !payload.success) error = payload.message || 'El servidor rechazó el cambio.';
        else {
          changed = true;
          row = { ...row, ...payload.resource, id };
        }
      } catch {
        changed = true;
        error = 'Sin confirmación de red. Verificá el estado antes de repetir.';
      }
      const changes = new Map(state.changes);
      const failures = new Map(state.errors);
      if (error) {
        if (previous) changes.set(id, previous);
        else changes.delete(id);
        failures.set(id, row.full_name + ' · ' + error);
      } else changes.set(id, { row, pending: false });
      emit({ changes, errors: failures, confirmed: state.confirmed + Number(!error), revision: state.revision + 1 });
      reconcile();
      return !error;
    },
    pending,
  };
}

let current: { scope: string; sync: ReturnType<typeof createDirectorySync> } | undefined;
export function directorySync(scope: string) {
  if (scope !== current?.scope) current = { scope, sync: createDirectorySync() };
  return current.sync;
}
