import { useOperationalCalendar } from '../../context/OperationalCalendarContext';
import { isCurrentFoxCut } from '../../utils/foxCommercialCut';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, Database, ExternalLink, RefreshCw, Search, TrendingDown, Users } from 'lucide-react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../auth/AuthProvider';
import { FoxUserMappingPanel } from './FoxUserMappingPanel';
import { FoxMonthlyHistory } from './FoxMonthlyHistory';

type Summary = { snapshot_date: string; total_leads: number; sin_gestion: number; con_gestion: number; cerrados: number; abiertos: number; vendidos: number };
type SellerMetric = Omit<Summary, 'snapshot_date'> & { seller_id: string | null; team_id: string | null; seller_name: string };
type CloseReason = { reason: string; total: number };
type Sync = { status: 'success' | 'pending'; lastSuccessfulRun: { snapshot_date: string; period_start: string; period_end: string; created_at: string; extracted_at: string | null } | null };

const CONNECTOR_ID = 'bldpnblpnalnocbbkppfdcjaodcjejdg';
type ConnectorReply = {ready?: boolean; success?: boolean; message?: string; progress?: string | null};
type ConnectorRuntime = {
  lastError?: unknown;
  sendMessage: (id: string, message: {type: string}, callback: (reply?: ConnectorReply) => void) => void;
};
async function sendConnectorMessage(type: string): Promise<ConnectorReply | undefined> {
  const runtime = (globalThis as unknown as {chrome?: {runtime?: ConnectorRuntime}}).chrome?.runtime;
  if (!runtime?.sendMessage) return;
  return new Promise(resolve => {
    const timeout = setTimeout(() => resolve(undefined), type === 'navefox:device-sync' ? 300000 : 5000);
    try {
      runtime.sendMessage(CONNECTOR_ID,{type},reply => {
        clearTimeout(timeout);
        resolve(runtime.lastError ? undefined : reply);
      });
    } catch {
      clearTimeout(timeout);
      resolve(undefined);
    }
  });
}

export const FoxMetricsPanel: React.FC = () => {
  const { currentUser, selectedTeamId } = useApp();
  const { session } = useAuth();
  const { today } = useOperationalCalendar();
  const currentMonth = today.slice(0,7);
  const [historyRefresh, setHistoryRefresh] = useState(0);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [bySeller, setBySeller] = useState<SellerMetric[]>([]);
  const [closeReasons, setCloseReasons] = useState<CloseReason[]>([]);
  const [sync, setSync] = useState<Sync | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [showAllSellers, setShowAllSellers] = useState(false);
  const [view,setView] = useState<'current'|'history'>('current');

  const [connectorReady, setConnectorReady] = useState(false);
  const [updatingFox, setUpdatingFox] = useState(false);
  const [foxProgress, setFoxProgress] = useState('');
  const [foxUpdateMessage, setFoxUpdateMessage] = useState('');
  const canImportManually = currentUser.role === 'admin' || currentUser.role === 'direccion';
  useEffect(() => {
    let active = true;
    if (session) void sendConnectorMessage('navefox:device-ready').then(result => {
      if (active) setConnectorReady(result?.ready === true);
    });
    return () => { active = false; };
  }, [session, view]);

  const [loadedScope, setLoadedScope] = useState('');
  const scope = JSON.stringify([currentUser.id, currentUser.role, selectedTeamId, currentMonth]);
  const load = useCallback(async () => {
    if (!session || view !== 'current') return;
    setLoading(true);
    try {
      const teamQuery = selectedTeamId !== 'all' ? `?teamId=${encodeURIComponent(selectedTeamId)}` : '';
      const response = await fetch(`/api/fox-leads-metrics${teamQuery}`, { headers: { Authorization: `Bearer ${session.access_token}` } });
      const payload = await response.json() as { success?: boolean; ready?: boolean; message?: string; summary?: Summary; bySeller?: SellerMetric[]; closeReasons?: CloseReason[]; sync?: Sync };
      if (!response.ok || !payload.success) throw new Error(payload.message || 'No se pudo consultar Fox CRM.');
      setLoadedScope(scope);
      setSummary(payload.ready ? payload.summary || null : null);
      setBySeller(payload.bySeller || []);
      setCloseReasons(payload.closeReasons || []);
      setSync(payload.sync || null);
      setMessage(payload.ready ? null : payload.message || 'Todavía no hay un corte de Fox cargado.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudo consultar Fox CRM.');
    } finally {
      setLoading(false);
    }
  }, [session, selectedTeamId, scope, view]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!updatingFox) return;
    let active = true;
    const timer = window.setInterval(async () => {
      const result = await sendConnectorMessage('navefox:device-progress');
      if (active && result?.progress) setFoxProgress(result.progress);
    }, 1000);
    return () => { active = false; window.clearInterval(timer); };
  }, [updatingFox]);
  const updateFox = async () => {
    setFoxProgress('Iniciando actualización…');
    setUpdatingFox(true);
    setFoxUpdateMessage('');
    try {
      const result = await sendConnectorMessage('navefox:device-sync');
      if (result?.success) {
        await load();
        setFoxUpdateMessage('Cartera Fox actualizada.');
      } else {
        if (canImportManually && (!result || !connectorReady)) {
          document.getElementById('fox-manual-import')?.scrollIntoView({block:'start'});
        }
        setFoxUpdateMessage(result?.message || (canImportManually
          ? 'Autorizá el conector o cargá el archivo en el panel de importación Fox.'
          : 'No se pudo contactar al conector autorizado.'));
      }
    } finally {
      setUpdatingFox(false);
    }
  };
  const fmt = (value: number | undefined) => Number(value || 0).toLocaleString('es-AR');
  const pct = (value: number | undefined) => summary?.total_leads ? `${Math.round((Number(value || 0) / summary.total_leads) * 100)}%` : '0%';
  const matchingSellers = useMemo(() => {
    const needle = search.trim().toLocaleLowerCase('es-AR');
    return needle ? bySeller.filter((row) => row.seller_name.toLocaleLowerCase('es-AR').includes(needle)) : bySeller;
  }, [bySeller, search]);
  const displayedSellers = showAllSellers ? matchingSellers : matchingSellers.slice(0, 15);
  const visible = session && loadedScope === scope && isCurrentFoxCut({sync,summary}, currentMonth);

  return <div className="space-y-6">
    <section className="flex flex-col justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900 p-5 md:flex-row md:items-center">
      <div><div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-400"><Database className="h-4 w-4" /> Fox CRM · {view === 'current' ? 'Cartera vigente' : 'Historial mensual'}</div><h2 className="mt-1 text-xl font-bold text-white">Control diario de leads</h2><p className="mt-1 text-xs text-slate-400">La situación se toma exclusivamente de <strong className="text-slate-200">Estado</strong>: “Sin Gestión” identifica un dato sin gestión.</p></div>
      <div className="flex items-center gap-3"><button type="button" onClick={() => view === 'history' ? setHistoryRefresh(n => n+1) : void load()} className="rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-200">Consultar de nuevo</button>{session && view === 'current' && (canImportManually || connectorReady) && <button type="button" onClick={() => void updateFox()} disabled={updatingFox} className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-200"><RefreshCw className={'h-3.5 w-3.5 ' + (updatingFox ? 'animate-spin' : '')} /> Actualizar</button>}<a href="https://foxcrm.net/app/reporte_cartera_leads.php" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-lg border border-orange-500/30 bg-orange-500/10 px-3 py-2 text-xs font-semibold text-orange-200 hover:bg-orange-500/20"><ExternalLink className="h-3.5 w-3.5" /> Ir a Fox CRM</a></div>
    </section>

    {(updatingFox || foxUpdateMessage) && <p role="status" className="text-sm text-slate-200">{updatingFox ? foxProgress : foxUpdateMessage}</p>}
    {view === 'current' && loadedScope === scope && <p className="text-xs text-slate-400">
      Última sincronización exitosa: {sync?.lastSuccessfulRun
        ? new Intl.DateTimeFormat('es-AR', {dateStyle:'short',timeStyle:'medium',timeZone:'America/Argentina/Buenos_Aires'}).format(new Date(sync.lastSuccessfulRun.created_at)) + ' ART'
        : 'Sin confirmación registrada'}
    </p>}
    <nav aria-label="Vistas Fox" className="flex gap-2"><button type="button" aria-pressed={view==='current'} onClick={()=>setView('current')} className="rounded border border-slate-700 px-3 py-2 text-xs text-slate-200">Cartera vigente</button><button type="button" aria-pressed={view==='history'} onClick={()=>setView('history')} className="rounded border border-slate-700 px-3 py-2 text-xs text-slate-200">Historial mensual</button></nav>
    {view === 'history' ? <FoxMonthlyHistory key={scope + historyRefresh} accessToken={session?.access_token} teamId={selectedTeamId} /> : <>
    {message && <section className="rounded-xl border border-slate-800 bg-slate-900 p-8 text-center text-sm text-slate-400"><BarChart3 className="mx-auto mb-3 h-8 w-8 text-slate-600" />{message}</section>}
    {!loading && !message && !visible && <p role="status" className="text-sm text-slate-300">Sin corte disponible para {currentMonth}. Consultá Historial mensual para meses anteriores.</p>}
    {visible && summary && <>
      <section className="rounded-lg border border-slate-800 bg-slate-900 px-4 py-3 text-xs text-slate-300">
        {sync?.status === 'success' && sync.lastSuccessfulRun
          ? <>Período Fox: {formatDate(sync.lastSuccessfulRun.period_start)} al {formatDate(sync.lastSuccessfulRun.period_end)} · extracción: {sync.lastSuccessfulRun.extracted_at ? formatDateTime(sync.lastSuccessfulRun.extracted_at) : 'no registrada'} · importación: {formatDateTime(sync.lastSuccessfulRun.created_at)}.</>
          : <>Sincronización: <strong className="text-amber-300">sin importación exitosa registrada</strong>.</>}
      </section>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5"><Kpi title="Cartera total" value={fmt(summary.total_leads)} detail={`Corte: ${summary.snapshot_date.slice(0, 10).split('-').reverse().join('/')}`} tone="text-white" /><Kpi title="Sin gestión" value={fmt(summary.sin_gestion)} detail={pct(summary.sin_gestion)} tone="text-amber-300" /><Kpi title="Con gestión" value={fmt(summary.con_gestion)} detail={pct(summary.con_gestion)} tone="text-sky-300" /><Kpi title="Abiertos" value={fmt(summary.abiertos)} detail={pct(summary.abiertos)} tone="text-violet-300" /><Kpi title="Cerrados" value={fmt(summary.cerrados)} detail={`Vendidos: ${fmt(summary.vendidos)}`} tone="text-emerald-300" /></div>
      <section className="rounded-xl border border-slate-800 bg-slate-900 p-5"><h3 className="flex items-center gap-2 text-sm font-bold text-white"><TrendingDown className="h-4 w-4 text-red-300" /> Motivos de cierre</h3><div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">{closeReasons.map(item => <div key={item.reason} className="flex items-center justify-between gap-4 rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-2.5 text-xs"><span className="text-slate-300">{item.reason}</span><span className="font-mono font-bold text-red-300">{fmt(item.total)}</span></div>)}</div></section>
      <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900"><div className="border-b border-slate-800 p-4"><div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="flex items-center gap-2 text-sm font-bold text-white"><Users className="h-4 w-4 text-sky-300" /> Cartera por vendedor</h3><p className="mt-1 text-xs text-slate-400">{selectedTeamId === 'all' ? 'Mostrando todos los equipos.' : 'Filtrado por el equipo seleccionado en la cabecera.'}</p></div><label className="relative block"><Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" /><input value={search} onChange={(event) => { setSearch(event.target.value); setShowAllSellers(false); }} placeholder="Buscar recurso" className="w-56 rounded border border-slate-700 bg-slate-950 py-2 pl-8 pr-3 text-xs text-white placeholder:text-slate-500" /></label></div></div><div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead className="bg-slate-950/60 text-[10px] uppercase tracking-wider text-slate-400"><tr><th className="px-4 py-3">Vendedor</th><th className="px-3 py-3 text-center">Total</th><th className="px-3 py-3 text-center">Sin gestión</th><th className="px-3 py-3 text-center">Con gestión</th><th className="px-3 py-3 text-center">Abiertos</th><th className="px-3 py-3 text-center">Cerrados</th><th className="px-3 py-3 text-center">Vendidos</th></tr></thead><tbody className="divide-y divide-slate-800">{displayedSellers.map(row => <tr key={`${row.seller_id || row.seller_name}-${row.team_id || ''}`} className="hover:bg-slate-800/30"><td className="px-4 py-3 font-semibold text-white">{row.seller_name}</td><td className="px-3 py-3 text-center font-mono text-slate-200">{fmt(row.total_leads)}</td><td className="px-3 py-3 text-center font-mono text-amber-300">{fmt(row.sin_gestion)}</td><td className="px-3 py-3 text-center font-mono text-sky-300">{fmt(row.con_gestion)}</td><td className="px-3 py-3 text-center font-mono text-violet-300">{fmt(row.abiertos)}</td><td className="px-3 py-3 text-center font-mono text-slate-200">{fmt(row.cerrados)}</td><td className="px-3 py-3 text-center font-mono text-emerald-300">{fmt(row.vendidos)}</td></tr>)}</tbody></table></div>{matchingSellers.length > 15 && <div className="flex items-center justify-between border-t border-slate-800 px-4 py-3 text-xs text-slate-400"><span>{showAllSellers ? `${matchingSellers.length} recursos` : `Mostrando 15 de ${matchingSellers.length}`}</span><button type="button" onClick={() => setShowAllSellers((current) => !current)} className="font-semibold text-sky-300 hover:text-sky-200">{showAllSellers ? 'Mostrar menos' : 'Mostrar todos'}</button></div>}</section>
      {['admin','direccion'].includes(currentUser.role) && <FoxUserMappingPanel canConfirm onSaved={() => void load()} />}
    </>}
    </>}
  </div>;
};

const Kpi: React.FC<{ title: string; value: string; detail: string; tone: string }> = ({ title, value, detail, tone }) => <section className="rounded-xl border border-slate-800 bg-slate-900 p-4"><p className="text-xs text-slate-400">{title}</p><p className={`mt-1 font-mono text-2xl font-bold ${tone}`}>{value}</p><p className="mt-1 text-[11px] text-slate-500">{detail}</p></section>;
const formatDate = (value: string) => value.slice(0, 10).split('-').reverse().join('/');
const formatDateTime = (value: string) => new Date(value).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' });
