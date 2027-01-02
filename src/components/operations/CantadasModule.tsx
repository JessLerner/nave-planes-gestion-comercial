import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FileCheck2, Pencil, Search, Trash2, X } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { useApp } from '../../context/AppContext';
import { useOperationalCalendar } from '../../context/OperationalCalendarContext';
import { periodState } from '../../utils/operationalCalendar';
import { cantadaFields, isCantadaReadOnly, type CantadaField, type CantadaRow } from '../../types/cantadas';

const heads = ['Fecha / Contrato', 'Cliente', 'Vehículo & Plan', 'Vendedor & Equipo', 'Cuota 1 / Cobrado', 'Condiciones', 'Estado', 'Acciones'];
const tableGrid = 'xl:grid xl:grid-cols-[0.8fr_1fr_1.15fr_1fr_1fr_1fr_0.8fr_1fr]';
const states: Record<string, string> = {
  pending_scoring: 'Cantada', apto_fabrica: 'Apta fábrica', ingresado_fabrica: 'Ingresada a fábrica', caido: 'Caída',
  annulled: 'Anulada', deposit_cancelled: 'Seña cancelada', unresolved: 'Pendiente de conciliación',
};
const show = (value: string | null | undefined) => value || '—';
const dateLabel = (value: string | null) => {
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (date) return `${date[3]}/${date[2]}/${date[1]}`;
  const cells = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value ?? '');
  return cells ? `${cells[1].padStart(2, '0')}/${cells[2].padStart(2, '0')}/${cells[3]}` : show(value);
};

type Result = {
  rows: CantadaRow[]; brands: string[]; more: boolean; canEdit: boolean; editEnabled: boolean; deleteEnabled: boolean;
  annulEnabled: boolean; syncEnabled: boolean; canViewPending: boolean; lastSync: string | null;
  coverage: { total: number; pending: number; excluded: number; reconciled: number } | null;
};
type Dialog = { row: CantadaRow; action: 'edit' | 'delete' | 'annul' | 'deposit_cancel'; intent: string };
const numberInput = (amount: string) => {
  const clean = amount.replace(/[^\d.,]/g, '');
  if (clean.includes(',')) return clean.replace(/\./g, '').replace(',', '.');
  return /^\d{1,3}(\.\d{3})+$/.test(clean) ? clean.replace(/\./g, '') : clean;
};

async function request(token: string, query = '', body?: object) {
  const response = await fetch('/api/cantadas' + query, {
    method: body ? 'POST' : 'GET', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) throw new Error(data.message || 'No se pudo consultar OP Cantadas.');
  return data;
}

const FieldGroup = ({ index, children }: { index: number; children: React.ReactNode }) => (
  <div role="cell" className="min-w-0 break-words px-1 py-1 xl:px-2 xl:py-2.5">
    <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-slate-500 xl:hidden">{heads[index]}</span>
    {children}
  </div>
);

function ActionsDialog({ draft, token, onClose, onSaved }: {
  draft: Dialog; token: string; onClose: () => void; onSaved: () => void;
}) {
  const [values, setValues] = useState<Partial<Record<CantadaField, string>>>({});
  const [feedback, setFeedback] = useState('');
  const [busy, setBusy] = useState(false);
  const initial = (key: CantadaField) => {
    const value = draft.row.fields[key] ?? '';
    return key === 'quota' || key === 'collected' ? numberInput(value) : value;
  };
  const title = { edit: 'Editar operación', delete: 'Eliminar operación',
    annul: 'Anular operación', deposit_cancel: 'Cancelar seña' }[draft.action];
  const informational = draft.action === 'deposit_cancel';
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || informational) return;
    setBusy(true);
    setFeedback('');
    try {
      await request(token, '', { id: draft.row.id, action: draft.action, intent: draft.intent, revision: draft.row.revision, fields: values, ...(draft.action === 'delete' ? { confirmDelete: true } : {}) });
      onSaved();
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'No se confirmó el cambio.');
    } finally { setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4">
      <section role="dialog" aria-modal="true" aria-labelledby="cantadas-dialog-title"
        className="max-h-[85vh] w-full max-w-lg overflow-auto rounded-xl border border-slate-700 bg-slate-900 p-5 shadow-xl"
        onKeyDown={event => { if (event.key === 'Escape' && !busy) onClose(); }}>
        <header className="mb-4 flex items-center justify-between">
          <h3 id="cantadas-dialog-title" className="font-semibold text-white">{title}</h3>
          <button type="button" autoFocus aria-label="Cerrar" onClick={onClose} disabled={busy}><X className="h-4 w-4" /></button>
        </header>
        {informational ? (
          <p className="text-sm text-slate-300">Dirección definirá las condiciones y los efectos de la cancelación de seña.</p>
        ) : (
          <form className="space-y-4" onSubmit={submit}>
            {draft.action === 'delete' ? (
              <p className="text-sm text-slate-300">La operación {show(draft.row.fields.subscription)} se eliminará de ID Ventas y NAVE.Plan. La acción es irreversible.</p>
            ) : draft.action === 'annul' ? (
              <p className="text-sm text-slate-300">La operación seguirá en OP Cantadas con estado Anulada.</p>
            ) : (
              <fieldset disabled={busy} className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                {cantadaFields.filter(([key]) => !isCantadaReadOnly(key)).map(([key, label]) => (
                  <label key={key} className="min-w-0 space-y-1 text-xs text-slate-400">
                    <span>{label}</span>
                    <input
                      inputMode={key === 'collected' || key === 'quota' ? 'decimal' : undefined}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2 text-slate-200"
                      value={values[key] ?? initial(key)}
                      maxLength={240}
                      onChange={event => {
                        const value = event.target.value;
                        setValues(previous => {
                          const next = { ...previous };
                          if (value === initial(key)) delete next[key];
                          else next[key] = value;
                          return next;
                        });
                      }} />
                  </label>
                ))}
              </fieldset>
            )}
            {feedback && <p role="alert" className="text-sm text-amber-300">{feedback}</p>}
            <div className="flex justify-end gap-3">
              <button type="button" onClick={onClose} disabled={busy} className="rounded-lg border border-slate-700 px-3 py-2 text-xs">Cancelar</button>
              <button disabled={busy || (draft.action === 'edit' && !Object.keys(values).length)} className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                {busy ? 'Procesando…' : draft.action === 'delete' ? 'Eliminar definitivamente' : draft.action === 'annul' ? 'Confirmar anulación' : 'Guardar cambios'}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}

export function CantadasModule({ active, onPresent }: { active: boolean; onPresent: (id: string) => void }) {
  const { session, user } = useAuth();
  const { selectedTeamId } = useApp();
  const { selected, loading: calendarLoading, error: calendarError, version, today } = useOperationalCalendar();
  const period = selected?.id;
  const editablePeriod = selected && periodState(selected, today) !== 'closed';
  const token = session?.access_token;
  const [query, setQuery] = useState('');
  const [brand, setBrand] = useState('');
  const [state, setState] = useState('');
  const [pendingView, setPendingView] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState('');
  const periodKey = JSON.stringify([period, selected?.start, selected?.end, version]);
  const [pagination, setPagination] = useState({ periodKey, page: 0 });
  const page = pagination.periodKey === periodKey ? pagination.page : 0;
  const setPage = (value: number | ((previous: number) => number)) =>
    setPagination({ periodKey, page: typeof value === 'number' ? value : value(page) });
  const [reload, refresh] = useState(0);
  const ownSaveEvent = useRef<Event | null>(null);
  const requestKey = JSON.stringify([periodKey, selectedTeamId, query, brand, state, pendingView, page, reload]);
  const [scopedResult, setResult] = useState<{ key: string; token: string; data?: Result; error?: string }>();
  const current = period && scopedResult?.key === requestKey && scopedResult.token === token ? scopedResult : undefined;
  const result = current?.data;
  const error = current?.error;
  const [loading, setLoading] = useState(false);
  const [dialog, setDialog] = useState<Dialog>();
  useEffect(() => {
    setPage(0);
    setDialog(undefined);
    setPendingView(false);
    setState('');
    setBrand('');
  }, [selectedTeamId, period]);
  useEffect(() => {
    if (!token || !period || !active) return;
    let relevant = true;
    const controller = new AbortController();
    const load = async () => {
      if (!relevant || document.visibilityState !== 'visible') return;
      try {
        const params = new URLSearchParams({ period, q: query, brand, state, page: String(page) });
        if (selectedTeamId !== 'all') params.set('teamId', selectedTeamId);
        else if (pendingView) params.set('view','pending');
        const response = await fetch('/api/cantadas?' + params, {
          cache: 'no-store', signal: controller.signal, headers: { Authorization: 'Bearer ' + token },
        });
        const data = await response.json();
        if (!relevant) return;
        if (!response.ok || !data.success) throw Error(data.message || 'No se pudo consultar OP Cantadas.');
        setResult({ key: requestKey, token, data });
      } catch (problem) {
        if (relevant) setResult({ key: requestKey, token, error: problem instanceof Error ? problem.message : 'No se pudo consultar OP Cantadas.' });
      } finally { if (relevant) setLoading(false); }
    };
    setLoading(true);
    const debounce = window.setTimeout(() => void load(), 180);
    const poll = window.setInterval(() => void load(), 15000);
    const onSalesUpdated = (event: Event) => {
      if (event !== ownSaveEvent.current) void load();
    };
    window.addEventListener('naveplan:sales-updated', onSalesUpdated);
    document.addEventListener('visibilitychange', load);
    return () => {
      relevant = false;
      controller.abort();
      window.clearTimeout(debounce);
      window.clearInterval(poll);
      window.removeEventListener('naveplan:sales-updated', onSalesUpdated);
      document.removeEventListener('visibilitychange', load);
    };
  }, [brand, query, state, pendingView, page, active, token, selectedTeamId, period, requestKey]);

  const open = (row: CantadaRow, action: Dialog['action']) => setDialog({ row, action, intent: crypto.randomUUID() });
  const onSaved = () => {
    setDialog(undefined);
    refresh(value => value + 1);
    const event = new Event('naveplan:sales-updated');
    ownSaveEvent.current = event;
    window.dispatchEvent(event);
    ownSaveEvent.current = null;
  };
  const sync = async () => {
    if (!token || syncing) return;
    setSyncing(true);
    setSyncMessage('');
    try {
      const outcome = await request(token, '', { action: 'refresh' });
      setSyncMessage(outcome.message);
      refresh(value => value + 1);
    } catch (problem) {
      setSyncMessage(problem instanceof Error ? problem.message : 'No se pudo actualizar ID Ventas.');
    } finally { setSyncing(false); }
  };
  if (!period) return <p role="status" className="text-sm text-slate-300">
    {calendarLoading ? 'Consultando períodos comerciales…' : calendarError || 'No hay un período comercial vigente. Elegí uno en Calendario operativo.'}
  </p>;
  return (
    <section aria-label="OP Cantadas" className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-800 bg-slate-900 px-4 py-3">
        <h2 className="mr-auto flex items-center gap-2 text-sm font-semibold text-white"><FileCheck2 className="h-4 w-4 text-blue-400" />OP Cantadas</h2>
        <label className="relative min-w-36 grow sm:grow-0">
          <span className="sr-only">Buscar por cliente, DNI o suscripción</span>
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-500" />
          <input placeholder="Cliente, DNI o suscripción" value={query}
            onChange={event => { setQuery(event.target.value); setPage(0); }}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-8 pr-2 text-xs text-white" />
        </label>
        <select aria-label="Marca" value={brand} onChange={event => { setBrand(event.target.value); setPage(0); }}
          className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white">
          <option value="">Todas las marcas</option>
          {result?.brands.map(name => <option key={name}>{name}</option>)}
        </select>
        <select aria-label="Estado operativo" value={state} onChange={event => { setState(event.target.value); setPage(0); }}
          className="rounded-lg border border-slate-700 bg-slate-950 p-2 text-xs text-white">
          <option value="">Todos los estados</option>
          {Object.entries(states).filter(([key]) => pendingView === (key === 'unresolved'))
            .map(([key,label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <button type="button" disabled={syncing || !result?.syncEnabled} onClick={() => void sync()}
          className="rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">{syncing ? 'Actualizando…' : 'ACTUALIZAR'}</button>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300">
        <span>Última sincronización {result?.lastSync ? new Intl.DateTimeFormat('es-AR', {
          dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Argentina/Buenos_Aires',
        }).format(new Date(result.lastSync)) : '—'}</span>
        {result?.coverage && <span>Último corte global · Origen {result.coverage.total} · Conciliadas {result.coverage.reconciled} · Pendientes {result.coverage.pending} · Excluidas {result.coverage.excluded}</span>}
        {result?.canViewPending && <button type="button" aria-pressed={pendingView}
          className="rounded border border-slate-700 px-2 py-1"
          onClick={() => { setPendingView(value => !value); setPage(0); setState(''); setBrand(''); }}>
          {pendingView ? 'Ver operaciones conciliadas' : 'Ver pendientes de conciliación'}
        </button>}
        {syncMessage && <span role="status">{syncMessage}</span>}
      </div>
      {pendingView && <p className="text-xs text-slate-300">Incidencias globales de conciliación de ID Ventas.</p>}
      {error && <p role="alert" className="text-sm text-amber-300">{error}</p>}
      <div role="table" aria-label="Ventas cantadas" aria-busy={loading}
        className="rounded-xl border border-slate-800 bg-slate-900 text-left text-xs">
        <div role="row" className={`hidden border-b border-slate-800 bg-slate-950/60 px-3 text-[10px] font-semibold uppercase tracking-wider text-slate-400 ${tableGrid}`}>
          {heads.map(head => <div role="columnheader" key={head} className="px-2 py-3">{head}</div>)}
        </div>
        {result?.rows.map(row => {
          const sale = row.fields;
          return (
            <div key={row.id} role="row" className={`grid grid-cols-2 gap-x-2 border-b border-slate-800 px-3 py-2 hover:bg-slate-800/40 sm:grid-cols-3 xl:gap-0 xl:py-0 ${tableGrid}`}>
              <FieldGroup index={0}><div className="font-mono font-semibold text-white">{show(sale.subscription)}</div><div className="text-slate-400">{dateLabel(sale.date)}</div></FieldGroup>
              <FieldGroup index={1}><div className="font-semibold text-slate-200">{show(sale.client)}</div></FieldGroup>
              <FieldGroup index={2}>
                <div className="font-semibold text-white">{[sale.brand, sale.model].filter(Boolean).join(' ') || '—'}</div>
                <div className="text-slate-300">{show(sale.plan)} · {show(sale.modality)}</div>
                <div className="text-slate-400">{show(sale.origin)}</div>
              </FieldGroup>
              <FieldGroup index={3}><div className="font-medium text-slate-100">{show(sale.seller)}</div><div className="text-slate-400">{show(sale.team)}</div></FieldGroup>
              <FieldGroup index={4}>
                <div className="font-mono text-white">{show(sale.quota)}</div>
                <div className="font-mono text-emerald-400">Cobrado {show(sale.collected)}</div>
                <div className="font-mono text-amber-300">Resta {show(sale.remaining)}</div>
              </FieldGroup>
              <FieldGroup index={5}>
                <div className="font-semibold text-slate-200">{show(sale.condition)}</div>
                <div className="text-slate-400">Descuento {show(sale.approvedBy)}</div>
                <div className="text-slate-400">Débito {show(sale.debit)}</div>
              </FieldGroup>
              <FieldGroup index={6}><span className="inline-block rounded bg-slate-800 px-1.5 py-0.5 text-slate-200">{states[row.state] ?? '—'}</span>
                {row.issue && <span className="block text-amber-300">Revisar en Conciliación de ventas</span>}
              </FieldGroup>
              <FieldGroup index={7}>
                {editablePeriod && user?.role === 'admin' && result.canEdit && <div className="flex items-center gap-1">
                  <button type="button" title={result.editEnabled && row.revision ? 'Editar operación' : 'Edición pendiente de habilitación o sincronización'}
                    aria-label="Editar operación" disabled={!result.editEnabled || !row.revision} onClick={() => open(row, 'edit')}
                    className="rounded p-1.5 text-blue-300 hover:bg-slate-800 disabled:opacity-40"><Pencil className="h-4 w-4" /></button>
                  <button type="button" title={result.deleteEnabled ? 'Eliminar operación' : 'Eliminación definitiva pendiente de habilitación'}
                    aria-label="Eliminar operación" disabled={!result.deleteEnabled} onClick={() => open(row, 'delete')}
                    className="rounded p-1.5 text-rose-300 hover:bg-slate-800 disabled:opacity-40"><Trash2 className="h-4 w-4" /></button>
                </div>}
                {user?.role === 'supervisor' && <div className="flex flex-wrap gap-1">
                  <button type="button" onClick={() => onPresent(row.id)} className="rounded bg-blue-600 px-2 py-1 text-[10px] font-semibold text-white">PRESENTAR</button>
                  <button type="button" disabled={!editablePeriod || !result.annulEnabled || row.state === 'annulled'} onClick={() => open(row, 'annul')}
                    className="rounded border border-amber-700 px-2 py-1 text-[10px] text-amber-200 disabled:opacity-50">ANULAR</button>
                  <button type="button" onClick={() => open(row, 'deposit_cancel')}
                    className="rounded border border-slate-600 px-2 py-1 text-[10px] text-slate-200">CANCELAR SEÑA</button>
                </div>}
              </FieldGroup>
            </div>
          );
        })}
        {!current && <p role="status" className="p-6 text-slate-400">Consultando ventas…</p>}
        {result?.rows.length === 0 && <p role="status" className="p-6 text-slate-400">No hay ventas para esta búsqueda.</p>}
      </div>
      {(page > 0 || result?.more) && <nav aria-label="Páginas de ventas" className="flex items-center justify-end gap-3 text-xs text-slate-300">
        <button disabled={!page || loading} onClick={() => setPage(value => value - 1)} className="rounded border border-slate-700 px-2 py-1 disabled:opacity-40">Anterior</button>
        <span>Página {page + 1}</span>
        <button disabled={!result?.more || loading} onClick={() => setPage(value => value + 1)} className="rounded border border-slate-700 px-2 py-1 disabled:opacity-40">Siguiente</button>
      </nav>}
      {dialog && result && active && token && <ActionsDialog draft={dialog} token={token} onClose={() => setDialog(undefined)}
        onSaved={onSaved} />}
    </section>
  );
}
