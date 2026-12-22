import { BulkStaffActions } from './BulkStaffActions';
import { UpdateRoster } from './UpdateRoster';
import { RosterDecision, type Choice } from './RosterDecision';
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { parseRosterWorkbook, type Decision, type ImportRow } from './parseRosterWorkbook';
import { FileUp, Pencil, RefreshCw, Search, X } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { AdministrativeStatusBadge } from './AdministrativeStatusBadge';
import { scopeLabels, type Preview, type Selection } from '../../../api/lib/roster-preview';

import { protectWrite, directorySync, projectDirectory, type Directory, type DirectoryRow } from './directorySync';

const hashFile = async (contents: ArrayBuffer) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',contents)), x=>x.toString(16).padStart(2,'0')).join('');
const upper = (value: unknown) => String(value ?? '').trim().toUpperCase();
const comparable = (value: string) => upper(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^A-Z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const matchScore = (reference: string, candidate: string) => {
  const ref = comparable(reference).split(' ').filter((token) => token.length > 1 && !/^\d+$/.test(token));
  const name = comparable(candidate).split(' ').filter((token) => token.length > 1);
  if (!ref.length || !name.length) return 0;
  return name.filter((token) => ref.some((value) => value === token || value.startsWith(token) || token.startsWith(value))).length / name.length;
};

export const LegajosDirectory: React.FC = () => {
  const { session, user } = useAuth();
  const canManageLegajos = ['admin','direccion', 'gerente', 'rrhh'].includes(user?.role || '') || Boolean(user?.capabilities?.includes('manage_legajos'));
  const scopeKey = JSON.stringify([session?.user?.id ?? user?.id, user?.role, user?.team_id, user?.staff_member_id, user?.capabilities]);
  const sync = useMemo(() => directorySync(scopeKey), [scopeKey]);
  const snapshot = useSyncExternalStore(sync.subscribe, sync.snapshot);
  const [reloadKey, reload] = React.useReducer(value => value + 1, 0);
  useEffect(() => {
    const invalidate = () => { latestLoad.current++; reload(); };
    window.addEventListener('naveplan:directory-invalidated', invalidate);
    return () => window.removeEventListener('naveplan:directory-invalidated', invalidate);
  }, []);
  const [base, setBase] = useState<{scope: string; data: Directory}>();
  const [q, setQ] = useState(''); const [area, setArea] = useState('');
  const [team, setTeam] = useState(''); const [status, setStatus] = useState('active'); const [page, setPage] = useState(1);
  const [administrativeStatus, setAdministrativeStatus] = useState('');
  const data = useMemo(() => projectDirectory(base?.scope === scopeKey ? base.data : undefined,
    snapshot.changes, { q, area, team, status, administrativeStatus }),
    [base, scopeKey, snapshot.changes, q, area, team, status, administrativeStatus]);
  const pending = Array.from(snapshot.changes.values()).filter(change => change.pending);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkMessage, setBulkMessage] = useState('');
  const closeBulk = () => { setBulkOpen(false); setSelectedIds([]); };
  useEffect(() => { closeBulk(); setBulkMessage(''); }, [user?.id, canManageLegajos]);
  const bulk = bulkOpen && canManageLegajos;
  const pageIds = (data?.rows || []).filter(row => row.active).map(row => row.id);
  const allSelected = pageIds.length > 0 && pageIds.every(id => selectedIds.includes(id));
  const [loading, setLoading] = useState(false); const [applying, setApplying] = useState(false);
  const [preview, setPreview] = useState<ImportRow[]>([]); const [previewMessage, setPreviewMessage] = useState('');
  const [editing, setEditing] = useState<DirectoryRow>();
  const [form, setForm] = useState({ full_name: '', dni: '', legajo: '', employment_type: '', role_id: '', responsible_staff_id: '', manager_staff_id: '', active: true, deactivation_type: 'administrative_correction', deactivation_reason: '', transfer_reason: '', roster_sells_in_own_team: false });
  const latestLoad = useRef(0);
  const reading = useRef<AbortController | null>(null);
  const uploadId = useRef(0);
  const reviewSource = useRef<{ rows: ReturnType<typeof parseRosterWorkbook>['reviewRows']; selection: Selection; fileHash: string; file: File } | null>(null);
  const [comparison, setComparison] = useState<Preview>();
  const canLoadInitial = user?.role === 'admin' || user?.role === 'direccion';
  const canImport = !user?.isPlatformOwner && (canLoadInitial || user?.role === 'rrhh');
  const [scope, setScope] = useState('');
  const [coverage, setCoverage] = useState<Selection['coverage'] | ''>('');
  const clearComparison = () => {
    uploadId.current++;
    setComparison(undefined); setPreview([]); setPreviewMessage('');
  };
  useEffect(() => {
    setComparison(undefined); setPreview([]); setPreviewMessage('');
    return () => { uploadId.current++; };
  }, [session?.access_token, canImport]);

  const load = async () => {
    if (!session) return;
    const revision = sync.snapshot().revision;
    const requestId = ++latestLoad.current;
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    setLoading(true);
    try {
      const params = new URLSearchParams({ q, area, team, status, administrative_status: administrativeStatus, page: String(page), size: '50' });
      const response = await fetch(`/api/resources-directory?${params}`, { signal: controller.signal, cache: 'no-store', headers: { Authorization: `Bearer ${session.access_token}` } });
      const payload = await response.json();
      if (requestId !== latestLoad.current) return;
      if (revision !== sync.snapshot().revision) return;
      if (response.ok && payload.success) {
        setBase({ scope: scopeKey, data: payload.data });
        sync.acknowledge(revision, payload.data.rows);
        if (!payload.data.rows.length && page > 1 && payload.data.total <= (page - 1) * 50)
          setPage(Math.max(1, Math.ceil(payload.data.total / 50)));
      }
      else setPreviewMessage(payload.message || 'No se pudo cargar la nómina.');
    } catch {
      if (requestId === latestLoad.current) setPreviewMessage('No se pudo cargar la nómina.');
    } finally { if (requestId === latestLoad.current) setLoading(false); }
  };

  useEffect(() => {
    const timeout = setTimeout(() => void load(), 200);
    return () => { clearTimeout(timeout); latestLoad.current++; reading.current?.abort(); };
  }, [session?.access_token, scopeKey, q, area, team, status, administrativeStatus, page, snapshot.refresh, reloadKey]);
  useEffect(() => { setPage(1); }, [q, area, team, status, administrativeStatus]);

  const confirmDecision = async (choice: Choice) => {
    if (!reviewSource.current || !session) throw new Error('Volvé a comparar el archivo.');
    const {file, ...source} = reviewSource.current;
    const revision = uploadId.current;
    const hash = await hashFile(await file.arrayBuffer());
    if (hash !== source.fileHash || revision !== uploadId.current) throw new Error('Cambió el archivo. Volvé a compararlo.');
    const result = await protectWrite(() => fetch('/api/hr-import', {method:'POST', headers:{ Authorization:`Bearer ${session.access_token}`, 'Content-Type':'application/json' },
      body:JSON.stringify({action:'confirm', ...source, choice})}));
    const payload = await result.json();
    if (!result.ok || !payload.success) throw new Error(payload.message || 'No se pudo confirmar.');
    window.dispatchEvent(new Event('naveplan:roster-updated'));
    reload();
  };
  const inspect = async (file?: File, initialLoad = false) => {
    if (!file || !session || !canImport || !scope || !coverage) return;
    const selection: Selection = scope.startsWith('team:')
      ? { scope: 'team', teamId: scope.slice(5), coverage }
      : { scope: scope as Selection['scope'], coverage };
    const current = ++uploadId.current;
    setPreview([]); setComparison(undefined); setPreviewMessage('Comparando con Legajos…');
    try {
      const contents = await file.arrayBuffer();
      const fileHash = await hashFile(contents);
      const { initialRows: parsed, reviewRows: sourceRows } = parseRosterWorkbook(contents);
      const result = await fetch('/api/hr-import', {
        method: 'POST', headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'preview', selection, fileHash, rows: sourceRows }),
      });
      const payload = await result.json();
      if (current !== uploadId.current) return;
      if (!result.ok || !payload.success) throw new Error(payload.message || 'No se pudo comparar la nómina.');
      if (!initialLoad || !payload.data.emptyRoster) {
        reviewSource.current = {rows:sourceRows, selection, fileHash, file};
        setComparison(payload.data); setPreviewMessage('Comparación de sólo lectura.');
        return;
      }
      // Only the legacy initial load uses inferred hierarchy.
      for (const row of parsed) if (row.decision === 'freelance') row.supervisor = '';
      // The manager of every subordinate is resolved recursively from the
      // matched supervisor. It is generic fuzzy matching, without exceptions
      // for individual people or organisations.
      const inheritedManager = (row: ImportRow, seen = new Set<number>()): string => {
        if (seen.has(row.line)) return row.manager;
        seen.add(row.line);
        const parent = parsed.filter((candidate) => candidate.name !== row.name)
          .map((candidate) => ({ candidate, score: matchScore(row.supervisor, candidate.name) }))
          .sort((a, b) => b.score - a.score)[0];
        if (!parent || parent.score < 0.75) return row.manager;
        return inheritedManager(parent.candidate, seen) || parent.candidate.manager || row.manager;
      };
      const hierarchy = parsed.map((row) => {
        if (!row.supervisor || row.decision === 'freelance') return row;
        const manager = inheritedManager(row);
        if (!manager) return row;
        return { ...row, manager,
          note: `${row.note}${row.manager && row.manager !== manager ? ' · Gerente informado reemplazado por herencia' : ''} · Gerente heredado desde supervisor` };
      });
      setPreview(hierarchy);
      setPreviewMessage(`${hierarchy.length} filas analizadas. No se cargó ningún recurso.`);
    } catch (error) {
      if (current !== uploadId.current) return;
      setPreview([]); setPreviewMessage(error instanceof Error ? error.message : 'No se pudo leer el archivo.');
    }
  };

  const apply = async () => {
    if (!session || preview.some((row) => row.decision === 'revisar')) return;
    setApplying(true);
    try {
      const response = await protectWrite(() => fetch('/api/hr-import', {
        method: 'POST', headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows: preview }),
      }));
      const result = await response.json();
      setPreviewMessage(result.success ? `${result.created} recursos y ${result.teams} equipos de venta cargados.${result.duplicateSourceRows ? ` Se omitieron ${result.duplicateSourceRows} fila(s) repetida(s) del archivo.` : ''}` : result.message || 'No se pudo cargar.');
      if (result.success) {
        setPreview([]);
        window.dispatchEvent(new Event('naveplan:roster-updated'));
        reload();
      }
    } finally { setApplying(false); }
  };

  const edit = (row: DirectoryRow) => {
    if (sync.snapshot().changes.get(row.id)?.pending) return;
    setEditing(row);
    setForm({ full_name: row.full_name, dni: row.dni || '', legajo: row.legajo || '', employment_type: row.employment_type || (row.is_coaching ? 'COACHING' : ''), role_id: row.role_id || '', responsible_staff_id: row.responsible_staff_id || '', manager_staff_id: row.effective_manager_source === 'manual' ? (row.effective_manager_staff_id || '') : '', active: row.active, deactivation_type: 'administrative_correction', deactivation_reason: '', transfer_reason: '', roster_sells_in_own_team: !!row.roster_sells_in_own_team });
  };
  const save = () => {
    if (sync.snapshot().imports || !session || !editing || !form.role_id) return;
    const sellerTransfer = selectedRole?.creates_seller_record && editing.active && form.active && editing.responsible_staff_id !== form.responsible_staff_id;
    if (sellerTransfer) {
      const destination = data?.responsibles.find((item) => item.id === form.responsible_staff_id)?.full_name || 'el supervisor seleccionado';
      if (!form.responsible_staff_id || !window.confirm(`Confirmar traslado de ${editing.full_name} desde ${editing.responsible_name || 'Sin supervisor'} hacia ${destination}. El cambio se guardará en Legajos y actualizará el equipo derivado.`)) return;
    }
    const responsible = data?.responsibles.find(item => item.id === form.responsible_staff_id);
    const destination = data?.teams.find(item => item.supervisor_staff_id === form.responsible_staff_id);
    const manager = data?.managers.find(item => item.id === form.manager_staff_id);
    const moved = (editing.responsible_staff_id || '') !== form.responsible_staff_id;
    const row: DirectoryRow = {
      ...editing, full_name: upper(form.full_name), dni: form.dni, legajo: form.legajo,
      active: form.active, employment_type: form.employment_type, role_id: form.role_id,
      role_name: selectedRole?.name, area_id: selectedRole?.area_id,
      responsible_staff_id: form.responsible_staff_id, responsible_name: responsible?.full_name,
      roster_sells_in_own_team: form.roster_sells_in_own_team, roster_incomplete_reason: null,
      team_id: moved ? destination?.id : editing.team_id, team_name: moved ? destination?.name : editing.team_name,
      effective_manager_staff_id: manager?.id ?? (moved ? undefined : editing.effective_manager_staff_id),
      effective_manager_name: manager?.full_name ?? (moved ? 'Por confirmar' : editing.effective_manager_name),
      effective_manager_source: manager ? 'manual' : 'inherited',
    };
    void sync.save(row, { id: editing.id, ...form }, session.access_token);
    setEditing(undefined);
  };

  const summary = useMemo(() => ({
    ready: preview.filter((row) => row.decision === 'listo').length,
    freelance: preview.filter((row) => row.decision === 'freelance').length,
    excluded: preview.filter((row) => row.decision === 'excluido').length,
    review: preview.filter((row) => row.decision === 'revisar').length,
  }), [preview]);
  const selectedRole = data?.roles.find((role) => role.id === form.role_id);
  const inheritsManagerFromSupervisor = Boolean(selectedRole?.creates_seller_record);
  const tone = (decision: Decision) => decision === 'listo' ? 'text-emerald-400' : decision === 'freelance' ? 'text-violet-300' : decision === 'excluido' ? 'text-slate-500' : 'text-amber-300';

  return <section className="space-y-4">
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-slate-900 p-3 text-xs"><span className="text-slate-400">Estado administrativo</span><select value={administrativeStatus} onChange={(event) => setAdministrativeStatus(event.target.value)} className="rounded border border-slate-700 bg-slate-950 px-2 py-1"><option value="">Todos</option><option value="coaching">Coaching</option><option value="alta_definitiva">Alta definitiva</option><option value="pending_classification">Pendiente de clasificación</option></select><AdministrativeStatusBadge status={administrativeStatus === 'coaching' || administrativeStatus === 'alta_definitiva' ? administrativeStatus : null} /></div>
    <div className="flex items-center justify-between"><div><h3 className="text-lg font-bold text-white">Legajos</h3><p className="text-xs text-slate-400">Nómina maestra con acceso según jerarquía.</p></div><button onClick={() => void load()} className="rounded border border-slate-700 p-2"><RefreshCw className={loading ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} /></button></div>
    {canManageLegajos && !bulk && <button className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white"
      onClick={() => { setBulkMessage(''); setBulkOpen(true); }}>Acciones masivas</button>}
    {bulkMessage && <p role="status" className="text-sm text-emerald-300">{bulkMessage}</p>}
    {bulk && session && <BulkStaffActions ids={selectedIds} token={session.access_token}
      canTerminate={['admin','direccion','rrhh'].includes(user?.role || '')} supervisors={data?.responsibles || []}
      stage={(items, destination) => sync.reserve(items.map(item => {
        const original = data?.rows.find(row => row.id === item.id) ?? {
          id:item.id, full_name:item.name, is_freelance:false, is_coaching:false, active:true,
        };
        if (!destination) return {...original, active:false};
        const team = data?.teams.find(entry => entry.supervisor_staff_id === destination);
        return {...original, responsible_staff_id:destination,
          responsible_name:data?.responsibles.find(entry => entry.id === destination)?.full_name,
          team_id:team?.id, team_name:team?.name};
      }))}
      clear={() => setSelectedIds([])} close={closeBulk} applied={message => {
        closeBulk(); clearComparison(); setBulkMessage(message);
      }} />}
    {!bulk && user?.role === 'admin' && session && <UpdateRoster key={user.id} allowBatch={!!user.isPlatformOwner} accessToken={session.access_token} beginImport={sync.beginImport} onApplied={clearComparison} />}
    {!bulk && canImport && <fieldset className="flex flex-wrap items-center gap-3 rounded border border-slate-700 p-3 text-sm">
      <legend>Comparar archivo de nómina</legend>
      <label>Alcance <select className="bg-slate-900" value={scope} onChange={e => { clearComparison(); setScope(e.target.value); setCoverage(''); }}>
        <option value="">Elegir alcance</option>
        <option value="all">{scopeLabels.all}</option><option value="administration">{scopeLabels.administration}</option>
        <optgroup label="Ventas"><option value="sales">Todos los equipos</option>{data?.teams.map(t => <option key={t.id} value={'team:'+t.id}>{t.name}</option>)}</optgroup>
        <optgroup label="Dirección"><option value="management">Gerencia</option><option value="directors">Dirección</option><option value="general">Administración General</option></optgroup>
      </select></label>
      <label>Cobertura <select className="bg-slate-900" value={coverage} disabled={!scope} onChange={e => { clearComparison(); setCoverage(e.target.value as typeof coverage); }}>
        <option value="">Elegir cobertura</option><option value="complete">Archivo completo del alcance</option><option value="partial">Archivo parcial</option>
      </select></label>
      <label><FileUp className="inline h-4 w-4" /> Archivo <input type="file" disabled={!coverage} accept=".xlsx,.xls" onChange={event => { void inspect(event.target.files?.[0]); event.target.value = ''; }} /></label>
    </fieldset>}
    {!bulk && canImport && comparison && <section className="space-y-2" aria-label="Comparación de nómina">
      <h4 className="font-semibold">Registros recibidos: {comparison.total}</h4>
      <p>{comparison.scopeLabel} · {comparison.coverage === 'complete' ? 'Archivo completo del alcance' : 'Archivo parcial. Las ausencias no se evalúan.'}</p>
      {canLoadInitial && scope === 'all' && coverage === 'complete' && comparison.emptyRoster && <label className="block">Nómina vacía · Iniciar el circuito de carga inicial<input type="file" accept=".xlsx,.xls" onChange={event => { void inspect(event.target.files?.[0], true); event.target.value = ''; }} /></label>}
      {Object.entries(comparison.items).map(([label, entries]) => <details key={label} className="rounded border border-slate-700 p-3">
        <summary className="cursor-pointer">{label === 'Ausencias para revisión' ? 'Empleados ausentes de la nueva nómina' : label} ({entries.length})</summary>
        <ul className="max-h-80 overflow-auto">{entries.map((item,index) => <li key={item.token || item.id || index} className="border-t border-slate-800 py-2 text-sm">
          <strong>{item.name}</strong>{item.line && ` · Fila ${item.line}`}
          {item.reasons.map(reason => <p key={reason}>{reason}</p>)}
          {item.differences.map(change => <p key={change.field}>{change.field}: {change.current} → {change.proposed} · {change.reason}</p>)}
          {(user?.role === 'rrhh' || user?.isPlatformOwner) && <RosterDecision item={item} group={label} confirm={confirmDecision} />}
        </li>)}</ul>
      </details>)}
    </section>}
    {previewMessage && <p className="rounded-lg border border-slate-800 bg-slate-900 p-3 text-xs text-slate-300">{previewMessage}</p>}
    {!bulk && preview.length > 0 && <>
      <div className="grid grid-cols-2 gap-2 text-xs md:grid-cols-4"><p className="rounded bg-emerald-500/10 p-2 text-emerald-300">{summary.ready} listos</p><p className="rounded bg-violet-500/10 p-2 text-violet-300">{summary.freelance} Freelance</p><p className="rounded bg-slate-800 p-2 text-slate-400">{summary.excluded} excluidos</p><p className="rounded bg-amber-500/10 p-2 text-amber-300">{summary.review} a revisar</p></div>
      <div className="max-h-80 overflow-auto rounded-xl border border-slate-800"><table className="w-full text-left text-xs"><thead className="sticky top-0 bg-slate-900 text-slate-400"><tr><th className="p-3">Recurso</th><th>DNI</th><th>Legajo</th><th>Cargo</th><th>Supervisor</th><th>Gerente</th><th>Decisión</th><th>Detalle</th></tr></thead><tbody>{preview.map((row) => <tr key={row.line} className="border-t border-slate-800"><td className="p-3 font-medium text-white">{row.name}</td><td>{row.dni || '—'}</td><td>{row.legajo}</td><td>{row.category || '—'}</td><td>{row.supervisor || '—'}</td><td>{row.manager || '—'}</td><td className={tone(row.decision)}>{row.decision}</td><td className="pr-3 text-slate-400">{row.note}</td></tr>)}</tbody></table></div>
      <button disabled={summary.review > 0 || applying} onClick={() => void apply()} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-slate-700">{applying ? 'Aplicando estructura…' : 'Aplicar estructura aprobada'}</button>
      {summary.review > 0 && <p className="text-xs text-amber-300">Resolvé los casos marcados antes de aplicar.</p>}
    </>}
    {snapshot.imports && <div role="status" className="rounded border border-amber-700 p-3 text-amber-300">
      {snapshot.imports.label} · Sincronizando · {snapshot.imports.hires} altas pendientes de confirmación
    </div>}
    {(pending.length > 0 || snapshot.confirmed > 0 || snapshot.errors.size > 0) &&
      <div className="sticky top-0 z-20 rounded bg-slate-900 p-3 text-sm">
        <div role="status">{pending.length > 0 && <span className="text-amber-300">Sincronizando {pending.length} · {pending.map(change => change.row.full_name).join(', ')} </span>}
          <span className="text-emerald-300">Guardados {snapshot.confirmed}</span>
          {!pending.length && <button className="ml-4" onClick={() => sync.clearErrors()}>Cerrar aviso</button>}
        </div>
        {Array.from(snapshot.errors, ([id, message]) => <p key={id} role="alert" className="text-red-300">{message}</p>)}
      </div>}
    <div className="flex items-center justify-between text-xs text-slate-400"><span>{data?.total ?? 0} recurso(s) encontrados</span></div><div className="grid gap-2 md:grid-cols-[1fr_180px_210px_140px]"><label className="relative"><Search className="absolute left-3 top-3 h-4 w-4 text-slate-500" /><input value={q} onChange={(event) => setQ(event.target.value)} placeholder="Nombre, apellido, DNI o legajo" className="w-full rounded border border-slate-700 bg-slate-950 py-2.5 pl-9 text-sm" /></label><select value={area} onChange={(event) => setArea(event.target.value)} className="rounded border border-slate-700 bg-slate-950 px-2 text-sm"><option value="">Todos los sectores</option>{data?.areas.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><select value={team} onChange={(event) => setTeam(event.target.value)} className="rounded border border-slate-700 bg-slate-950 px-2 text-sm"><option value="">Todos los equipos</option>{data?.teams.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select><select value={status} onChange={(event) => setStatus(event.target.value)} className="rounded border border-slate-700 bg-slate-950 px-2 text-sm"><option value="active">Activos</option><option value="inactive">No activos</option>{(['admin','direccion','rrhh'].includes(user?.role || '') || user?.capabilities?.some(capability => ['view_legajos','manage_legajos'].includes(capability))) && <option value='incomplete'>Incompletos</option>}<option value="all">Todos</option></select></div>
    <div className="overflow-x-auto rounded-xl border border-slate-800"><table className="min-w-[1080px] w-full text-left text-xs"><thead className="sticky top-0 z-10 bg-slate-900 text-slate-400 shadow-sm [&>tr>th]:border-r [&>tr>th]:border-slate-800 [&>tr>th]:px-3 [&>tr>th]:py-3"><tr>{bulk && <th><input type="checkbox" aria-label="Seleccionar activos de esta página" disabled={loading || !!pending.length || !pageIds.length}
      checked={allSelected} onChange={() => setSelectedIds(ids => allSelected
        ? ids.filter(id => !pageIds.includes(id)) : [...new Set([...ids, ...pageIds])])} /></th>}<th>Nombre y apellido</th><th>DNI</th><th>Responsable</th><th>Gerente responsable</th><th>Cargo</th><th>Estado operativo</th><th>Estado administrativo</th><th /></tr></thead><tbody className="[&>tr>td]:border-r [&>tr>td]:border-slate-800 [&>tr>td]:px-3 [&>tr>td]:py-3">{data?.rows.map((row) => <tr key={row.id} className="border-t border-slate-800">{bulk && <td><input type="checkbox" aria-label={'Seleccionar ' + row.full_name} disabled={loading || !!pending.length || !row.active}
      checked={selectedIds.includes(row.id)} onChange={() => setSelectedIds(ids => ids.includes(row.id)
        ? ids.filter(id => id !== row.id) : [...ids, row.id])} /></td>}<td className="font-medium">{row.full_name}{row.is_freelance && <span className="ml-2 text-violet-300">Freelance</span>}</td><td>{row.dni || '—'}</td><td>{row.responsible_name || 'Sin responsable'}</td><td>{row.effective_manager_name || 'Sin gerente'}</td><td>{row.role_name || 'Sin cargo'}</td><td className={row.active ? 'text-emerald-400' : 'text-slate-500'}>{row.roster_incomplete_reason && row.active ? <><strong className='text-amber-300'>Incompleto</strong><p className='text-slate-300'>{row.roster_incomplete_reason}</p></> : row.active ? 'Activa' : 'No activa'}</td><td><AdministrativeStatusBadge status={row.administrative_status} /></td><td className="space-x-2"><button disabled={bulk || !!snapshot.imports || snapshot.changes.get(row.id)?.pending} onClick={() => edit(row)} className="inline-flex items-center gap-1 text-indigo-300 hover:text-white"><Pencil className="h-3.5 w-3.5" />{snapshot.changes.get(row.id)?.pending ? "Sincronizando…" : "Editar"}</button>{user?.role === 'rrhh' && <button disabled title="Se habilitará con el circuito documental laboral." className="text-slate-500 disabled:cursor-not-allowed">Alta definitiva</button>}</td></tr>)}{!loading && !data?.rows.length && <tr><td colSpan={bulk ? 9 : 8} className="p-10 text-center text-slate-500">No hay recursos para los filtros seleccionados.</td></tr>}</tbody></table></div><div className="flex items-center justify-between text-xs text-slate-400"><span>Página {page} de {Math.max(1, Math.ceil((data?.total || 0) / 50))}</span><div className="flex gap-2"><button disabled={page <= 1 || loading} onClick={() => setPage((value) => value - 1)} className="rounded border border-slate-700 px-3 py-1 disabled:opacity-40">Anterior</button><button disabled={page >= Math.ceil((data?.total || 0) / 50) || loading} onClick={() => setPage((value) => value + 1)} className="rounded border border-slate-700 px-3 py-1 disabled:opacity-40">Siguiente</button></div></div>
    {editing && <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/80 p-4"><div className="w-full max-w-2xl rounded-xl border border-slate-700 bg-slate-900 p-5 shadow-2xl"><div className="mb-4 flex items-center justify-between"><div><h4 className="font-bold text-white">Editar recurso</h4>{editing.roster_incomplete_reason && <p className="mt-1 text-xs text-amber-300">{editing.roster_incomplete_reason}</p>}{selectedRole?.creates_seller_record && <p className="mt-1 text-xs text-slate-400">Vendedor: {editing.responsible_name || 'Sin supervisor'} · {editing.team_name || 'Sin equipo derivado'}</p>}</div><button onClick={() => setEditing(undefined)}><X className="h-4 w-4" /></button></div><div className="grid gap-3 md:grid-cols-2"><label className="text-xs text-slate-400">Nombre<input value={form.full_name} onChange={(event) => setForm({ ...form, full_name: event.target.value })} className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-2 text-sm text-white" /></label><label className="text-xs text-slate-400">DNI<input value={form.dni} onChange={(event) => setForm({ ...form, dni: event.target.value })} className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-2 text-sm text-white" /></label><label className="text-xs text-slate-400">Legajo / Coaching<input value={form.legajo} onChange={(event) => setForm({ ...form, legajo: event.target.value })} className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-2 text-sm text-white" /></label><label className="text-xs text-slate-400">Nómina<input value={form.employment_type} onChange={(event) => setForm({ ...form, employment_type: event.target.value })} className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-2 text-sm text-white" /></label><label className="text-xs text-slate-400">Gerente responsable<select value={inheritsManagerFromSupervisor ? '' : form.manager_staff_id} disabled={inheritsManagerFromSupervisor} onChange={(event) => setForm({ ...form, manager_staff_id: event.target.value })} className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-2 text-sm text-white disabled:cursor-not-allowed disabled:opacity-60"><option value="">{inheritsManagerFromSupervisor ? `Heredado del supervisor: ${editing.effective_manager_name || 'Sin gerente'}` : `Según responsable${editing.effective_manager_name ? `: ${editing.effective_manager_name}` : ''}`}</option>{!inheritsManagerFromSupervisor && data?.managers.filter((item) => item.id !== editing.id).map((item) => <option key={item.id} value={item.id}>{item.full_name}</option>)}</select></label><label className="text-xs text-slate-400">Cargo<select value={form.role_id} onChange={(event) => setForm({ ...form, role_id: event.target.value, manager_staff_id: data?.roles.find((role) => role.id === event.target.value)?.creates_seller_record ? '' : form.manager_staff_id })} className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-2 text-sm text-white"><option value="">Seleccionar cargo</option>{data?.roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}</select></label><label className="text-xs text-slate-400">{selectedRole?.creates_seller_record ? 'Supervisor de destino' : 'Responsable directo'}<select value={form.responsible_staff_id} onChange={(event) => setForm({ ...form, responsible_staff_id: event.target.value })} className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-2 text-sm text-white"><option value="">{selectedRole?.creates_seller_record ? 'Seleccionar supervisor activo' : 'Sin asignar'}</option>{data?.responsibles.filter((item) => item.id !== editing.id && (!selectedRole?.creates_seller_record || item.app_role_mapping === 'supervisor')).map((item) => <option key={item.id} value={item.id}>{item.full_name}</option>)}</select></label>{selectedRole?.creates_seller_record && editing.responsible_staff_id !== form.responsible_staff_id && <label className="text-xs text-slate-400">Motivo del traslado (opcional)<input value={form.transfer_reason} onChange={(event) => setForm({ ...form, transfer_reason: event.target.value })} placeholder="Motivo o referencia" className="mt-1 w-full rounded border border-slate-700 bg-slate-950 p-2 text-sm text-white" /></label>}</div>{selectedRole?.app_role_mapping === 'supervisor' && <label className="mt-4 flex items-center gap-2 text-sm text-slate-200"><input type="checkbox" checked={form.roster_sells_in_own_team} onChange={event => setForm({ ...form, roster_sells_in_own_team: event.target.checked })} />Computar sus ventas en su propio equipo</label>}<label className="mt-4 flex items-center gap-2 text-sm text-slate-200"><input type="checkbox" checked={form.active} onChange={(event) => setForm({ ...form, active: event.target.checked })} />Recurso activo</label>{!form.active && <div className="mt-3 grid gap-3 rounded-lg border border-amber-900/70 bg-amber-950/20 p-3 md:grid-cols-2"><label className="text-xs text-amber-200">Tipo de baja<select value={form.deactivation_type} onChange={(event) => setForm({ ...form, deactivation_type: event.target.value })} className="mt-1 w-full rounded border border-amber-800 bg-slate-950 p-2 text-sm text-white"><option value="administrative_correction">Corrección administrativa — no contabiliza rotación</option><option value="termination">Baja real — contabiliza rotación</option></select></label><label className="text-xs text-amber-200">Motivo / nota<input value={form.deactivation_reason} onChange={(event) => setForm({ ...form, deactivation_reason: event.target.value })} placeholder="Opcional" className="mt-1 w-full rounded border border-amber-800 bg-slate-950 p-2 text-sm text-white" /></label></div>}<div className="mt-5 flex justify-end gap-2"><button onClick={() => setEditing(undefined)} className="rounded px-3 py-2 text-sm">Cancelar</button><button disabled={!form.role_id} onClick={() => void save()} className="rounded bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:bg-slate-700">Guardar cambios</button></div></div></div>}
  </section>;
};
