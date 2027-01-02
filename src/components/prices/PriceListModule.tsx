import React, { useEffect, useState } from 'react';
import { CarFront, Download, Funnel, RefreshCw, Search, Tag } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { getPriceLists, getPriceSheetJob, syncMonthlyPriceSheet, type PriceListsResponse, type PriceSheetResult, type PriceSheetJob } from '../../services/prices/priceListsApi';
import { exportPriceListXlsx, printPriceListPdf, priceListRows } from '../../services/prices/priceListExport';

const syncTime = new Intl.DateTimeFormat('es-AR', { dateStyle:'short', timeStyle:'short', timeZone:'America/Argentina/Buenos_Aires' });
const money = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });

export const PriceListModule: React.FC = () => {
  const { session } = useAuth();
  const token = session?.access_token;
  const [data, setData] = useState<PriceListsResponse>();
  const [versionId, setVersionId] = useState('');
  const [message, setMessage] = useState('');
  const [working, setWorking] = useState(false);
  const [results, setResults] = useState<PriceSheetResult[]>([]);
  const [search, setSearch] = useState('');
  const [planFilter, setPlanFilter] = useState('Todos');

  const [month, setMonth] = useState('');
  const [lastSuccess, setLastSuccess] = useState<string | null>();
  const [job, setJob] = useState<PriceSheetJob | null>(null);

  useEffect(() => {
    setJob(null);
    setLastSuccess(undefined);
    setData(undefined);
    setVersionId('');
    setResults([]);
    setMessage('');
    setPollPaused(false);
    if (!token) return;
    let active = true;
    void getPriceLists(token).then(value => { if (active) setData(value); })
      .catch((error: Error) => { if (active) setMessage(error.message); });
    return () => { active = false; };
  }, [token]);

  const bridge = data?.can_sync;
  const jobActive = job?.state === 'pending' || job?.state === 'running';
  const [pollError,setPollError] = useState(false);
  const [pollPaused,setPollPaused] = useState(false);
  const [pollRevision,setPollRevision] = useState(0);
  useEffect(() => {
    if (!bridge || !token || pollPaused || (job && !jobActive)) return;
    const controller = new AbortController();
    const deadline = Date.now()+12*60_000;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function poll(accessToken: string) {
      try {
        const {job: next,last_success_at: lastSuccessAt} = await getPriceSheetJob(accessToken,controller.signal);
        if (controller.signal.aborted) return;
        setLastSuccess(lastSuccessAt);
        setPollError(false);
        failures = 0;
        if (next && next.state !== 'pending' && next.state !== 'running') {
          setResults(next.results ?? []);
          setJob(next);
          return;
        }
        setJob(next);
        if (!next) return;
      } catch {
        if (controller.signal.aborted) return;
        failures++;
        setPollError(true);
      }
      if (failures >= 4 || Date.now() >= deadline) {
        setPollPaused(true);
        return;
      }
      timer = setTimeout(() => void poll(accessToken),2000);
    }
    void poll(token);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [bridge, token, job?.id, jobActive, pollPaused, pollRevision]);

  useEffect(() => {
    if (!token || job?.state !== 'success') return;
    let active = true;
    void getPriceLists(token).then(refreshed => {
      if (active) setData(refreshed);
    }).catch(() => {
      if (active) setMessage('La actualización terminó. No se pudo recargar el listado en esta pantalla.');
    });
    return () => { active = false; };
  }, [token, job?.state, job?.id]);

  const update = async () => {
    if (!token || working || jobActive) return;
    setWorking(true);
    setResults([]);
    setMessage('');
    try {
      const response = await syncMonthlyPriceSheet(token);
      setPollError(false);
      setPollPaused(false);
      setJob(response.job);
      if (response.job.state === 'success' || response.job.state === 'error') {
        setResults(response.job.results ?? []);
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudo actualizar.');
      setPollPaused(false);
      setPollRevision(revision=>revision+1);
    } finally { setWorking(false); }
  };
  const versions = (data?.versions ?? []).filter(version => !month || version.effective_date.slice(0, 7) === month);
  const selected = versions.find(version => version.id === versionId) ?? versions.find(version => version.status === 'published_to_managers') ?? versions.find(version => version.status === 'archived') ?? versions[0];
  const options = selected && data ? {
    brand: selected.brand, effectiveDate: selected.effective_date.slice(0,10),
    items: (data.items ?? []).filter(item => item.price_list_version_id === selected.id),
    segments: data.segments ?? [], includeCuota1: data.scope === 'manage',
  } : undefined;
  const table = options ? priceListRows(options) : undefined;
  const planTypes = options ? Array.from(new Set(options.items.map(item => item.plan_type))) : [];
  const filteredRows = options && table ? options.items.map((item, index) => ({ item, row: table.values[index] })).filter(({ item }) =>
    (!search || item.model.toLowerCase().includes(search.toLowerCase())) && (planFilter === 'Todos' || item.plan_type === planFilter)
  ) : [];

  const downloadPdf = () => {
    if (options) try { printPriceListPdf(options); } catch (error) { setMessage((error as Error).message); }
  };
  const downloadExcel = () => {
    if (options) try { exportPriceListXlsx(options); } catch { setMessage('No se pudo descargar la lista en Excel.'); }
  };
  const average = options?.items.length
    ? options.items.reduce((sum, item) => sum + Number(item.basic_value || 0), 0) / options.items.length : 0;

  return <section className="space-y-6 rounded-3xl border border-blue-500/20 bg-[radial-gradient(circle_at_top_right,rgba(37,99,235,.18),transparent_38%),linear-gradient(145deg,#07111f,#0b1020_55%,#101827)] p-4 text-slate-100 shadow-2xl shadow-blue-950/50 sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-4 border-b border-cyan-400/15 pb-5">
      <div className="flex items-start gap-3">
        <div className="rounded-xl border border-cyan-400/40 bg-cyan-400/10 p-2.5 text-cyan-300 shadow-lg shadow-cyan-500/10"><Tag className="h-5 w-5" /></div>
        <div><h2 className="text-2xl font-bold tracking-tight">Listas de precios</h2><p className="mt-1 text-sm text-slate-400">Consulta, descarga y gestión de listas publicadas por marca.</p></div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative"><Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" /><input type="month" value={month} onChange={event => setMonth(event.target.value)} className="rounded-xl border border-slate-700 bg-slate-950/70 py-2 pl-9 pr-3 text-sm text-slate-200" aria-label="Buscar por mes" /></label>
        {versions.length > 0 && <div>
          <label htmlFor="price-list-history" className="block text-xs text-cyan-300">Versión e historial</label>
        <select id="price-list-history" value={selected?.id} onChange={event => setVersionId(event.target.value)} className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-3 font-semibold text-white outline-none focus:border-cyan-400">
          {versions.map(version => <option value={version.id} key={version.id}>
            {version.brand} · {version.effective_date.slice(0,10)} · v{version.version_number} · {version.status === 'draft' ? 'Pendiente de respaldo' : version.status === 'archived' ? 'Histórica' : 'Vigente'}
          </option>)}
        </select>
        </div>}
        {data?.can_sync && <button type="button" disabled={working || jobActive} onClick={() => void update()} className="inline-flex items-center gap-2 rounded-xl border border-cyan-400/40 bg-cyan-500/15 px-3 py-2 text-sm font-semibold text-cyan-100 hover:bg-cyan-500/25 disabled:opacity-60">
          <RefreshCw className="h-4 w-4" />{working ? 'Actualizando…' : 'Actualizar listas'}
        </button>}
      </div>
    </div>
    <div role="status" className="space-y-1 text-sm">
      {bridge && lastSuccess !== undefined && <p>Última sincronización exitosa {lastSuccess ? syncTime.format(new Date(lastSuccess)) : 'Sin registro'}</p>}
      {message && <p>{message}</p>}
      {job && <p>{{
        pending: 'En espera de que Google Sheets tome la solicitud',
        running: job.results?.some(result=>result.status === 'pending_review') ? (job.backup_total
            ? 'Respaldos verificados: ' + (job.backup_verified ?? 0) + ' de ' + job.backup_total
            : 'Confirmando respaldo privado')
          : 'Google Sheets está leyendo y entregando la lista',
        success: results.length > 0 && results.every(result => result.status === 'unchanged')
          ? 'Google Sheets no tiene cambios' : 'Actualización finalizada',
        error: job.message ?? 'La actualización terminó con errores',
      }[job.state]}</p>}
      {pollError && bridge && !pollPaused && <p>No se pudo consultar el estado. Reintentando…</p>}
      {pollPaused && bridge && <div>
        <p>Se pausó el seguimiento. Podés consultar el resultado del mismo pedido.</p>
        <button type="button" className="underline" onClick={() => { setPollError(false); setPollPaused(false); }}>Reanudar seguimiento</button>
      </div>}
      {results.length > 0 && <ul>{results.map(result => <li key={result.brand}>
        {result.brand} · {result.status === 'published' ? 'Actualizada' : result.status === 'pending_review' ? 'Pendiente de respaldo' : result.status === 'unchanged' ? 'Sin cambios' : result.message ?? 'Error. Se conservó la última lista válida.'}
      </li>)}</ul>}
    </div>
    {versions.length ? <div className="grid gap-4 rounded-2xl border border-blue-400/30 bg-slate-900/70 p-4 shadow-[0_0_28px_rgba(14,165,233,.08)] lg:grid-cols-[1.5fr_1fr_1fr_1fr]">
      <div>
        <div className="mt-3 flex gap-2">
          <button type="button" onClick={downloadPdf} className="inline-flex items-center gap-2 rounded-lg border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs font-bold text-rose-100"><Download className="h-3.5 w-3.5" />PDF</button>
          <button type="button" onClick={downloadExcel} className="inline-flex items-center gap-2 rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs font-bold text-emerald-100"><Download className="h-3.5 w-3.5" />XLSX</button>
        </div>
      </div>
      <div className="rounded-xl border border-violet-400/20 bg-violet-500/5 p-3">
        <div className="text-xs uppercase tracking-wider text-violet-300">Resumen de la lista</div>
        <div className="mt-3 grid grid-cols-3 gap-2 text-center">
          <div><div className="text-2xl font-bold">{options?.items.length ?? 0}</div><div className="text-[10px] text-slate-400">Modelos</div></div>
          <div><div className="text-2xl font-bold">{planTypes.length}</div><div className="text-[10px] text-slate-400">Planes</div></div>
          <div><div className="text-2xl font-bold">{options ? Math.max(...options.items.map(item => item.total_installments)) : 0}</div><div className="text-[10px] text-slate-400">Cuotas máx.</div></div>
        </div>
      </div>
      <div className="rounded-xl border border-cyan-400/20 bg-cyan-500/5 p-3">
        <div className="text-xs uppercase tracking-wider text-cyan-300">Valor básico por plan (promedio)</div>
        <div className="mt-3 flex h-14 items-end gap-2">
          {[70, 100, 80].map((percent, index) => <div key={percent} className="flex-1">
            <div className={`h-${percent === 100 ? '14' : percent === 80 ? '11' : '9'} rounded-t bg-gradient-to-t ${index === 1 ? 'from-cyan-500 to-blue-300' : 'from-violet-500 to-fuchsia-300'}`} />
            <div className="mt-1 text-center text-[10px] text-slate-400">{percent}%</div>
          </div>)}
        </div>
        <div className="mt-1 text-xs text-slate-400">Promedio {money.format(average)}</div>
      </div>
      <div className="rounded-xl border border-emerald-400/20 bg-emerald-500/5 p-3">
        <div className="text-xs uppercase tracking-wider text-emerald-300">Estado de la lista</div>
        <div className="mt-3 text-xl font-bold text-emerald-300">{selected?.status === 'draft' ? 'Pendiente de respaldo' : selected?.status === 'archived' ? 'Histórica' : 'Publicada'}</div>
        <div className="mt-1 text-xs text-slate-400">{selected?.effective_date.slice(0,10)} · versión {selected?.version_number}</div>
        <div className="mt-3 h-1 rounded bg-gradient-to-r from-emerald-400 via-cyan-400 to-blue-500" />
      </div>
    </div> : data && <p>Todavía no hay listas importadas desde Google Sheets.</p>}
    {options && table && <>
      <div className="grid gap-3 md:grid-cols-4">
        <div className="rounded-xl border border-cyan-500/50 bg-gradient-to-br from-cyan-950/50 to-slate-900 p-4"><div className="text-xs uppercase tracking-wider text-cyan-300">Modelos</div><div className="mt-2 text-3xl font-bold">{options.items.length}</div><div className="text-xs text-slate-400">en esta lista</div></div>
        <div className="rounded-xl border border-violet-500/50 bg-gradient-to-br from-violet-950/50 to-slate-900 p-4"><div className="text-xs uppercase tracking-wider text-violet-300">Tipos de plan</div><div className="mt-2 text-3xl font-bold">{planTypes.length}</div><div className="text-xs text-slate-400">configurados</div></div>
        <div className="rounded-xl border border-fuchsia-500/50 bg-gradient-to-br from-fuchsia-950/50 to-slate-900 p-4"><div className="text-xs uppercase tracking-wider text-fuchsia-300">Cuotas máximas</div><div className="mt-2 text-3xl font-bold">{Math.max(...options.items.map(item => item.total_installments))}</div><div className="text-xs text-slate-400">meses</div></div>
        <div className="rounded-xl border border-emerald-500/50 bg-gradient-to-br from-emerald-950/50 to-slate-900 p-4"><div className="text-xs uppercase tracking-wider text-emerald-300">Estado</div><div className="mt-2 text-xl font-bold text-emerald-300">Publicada</div><div className="text-xs text-slate-400">vigencia {selected?.effective_date.slice(0,10)}</div></div>
      </div>
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-cyan-400/20 bg-slate-900/80 p-3 shadow-lg shadow-cyan-950/20">
        <div className="flex gap-2 overflow-x-auto">{['Todos', ...planTypes].map(type => <button type="button" key={type} onClick={() => setPlanFilter(type)} className={`rounded-lg px-3 py-2 text-xs font-semibold ${planFilter === type ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}`}>{type}{type === 'Todos' ? ` (${options.items.length})` : ` (${options.items.filter(item => item.plan_type === type).length})`}</button>)}</div>
        <div className="relative ml-auto"><Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar modelo…" className="min-w-56 rounded-lg border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-sm text-white outline-none focus:border-blue-500" /></div>
        <button type="button" className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-semibold text-slate-300"><Funnel className="h-4 w-4" />Filtros</button>
      </div>
      <div className="overflow-auto rounded-xl border border-slate-700/80">
        <table className="min-w-full border-collapse text-left text-sm">
          <thead className="bg-gradient-to-r from-slate-950 via-slate-900 to-blue-950/40 text-[11px] font-bold uppercase tracking-wider text-slate-300"><tr>{table.headers.map(header => <th scope="col" className="whitespace-nowrap border-b border-blue-500/30 px-4 py-4" key={header}>{header}</th>)}</tr></thead>
          <tbody>{filteredRows.map(({item,row},index) => <tr key={item.id} className={`${index % 2 ? 'bg-blue-950/20' : 'bg-slate-950/20'} transition-colors hover:bg-cyan-950/40`}>
            {row.map((value,column) => <td className={`${column === 0 ? 'font-semibold text-white' : 'text-slate-200'} border-b border-slate-800 px-4 py-4 tabular-nums`} key={table.headers[column]}>
              {column === 0 && <CarFront className="mr-2 inline h-4 w-4 text-cyan-300" />}
              {typeof value === 'number' && column >= 3 ? money.format(value) : value ?? '—'}
            </td>)}
          </tr>)}</tbody>
        </table>
      </div>
    </>}
  </section>;
};
