import React, { useEffect, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { getPriceLists, getPriceSheetJob, syncMonthlyPriceSheet, type PriceListsResponse, type PriceSheetResult, type PriceSheetJob } from '../../services/prices/priceListsApi';
import { exportPriceListXlsx, printPriceListPdf, priceListRows } from '../../services/prices/priceListExport';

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

  const [job, setJob] = useState<PriceSheetJob | null>(null);

  useEffect(() => {
    setJob(null);
    setData(undefined);
    setVersionId('');
    setResults([]);
    setMessage('');
    if (!token) return;
    let active = true;
    void getPriceLists(token).then(value => { if (active) setData(value); })
      .catch((error: Error) => { if (active) setMessage(error.message); });
    return () => { active = false; };
  }, [token]);

  const bridge = data?.can_sync;
  const jobActive = job?.state === 'pending' || job?.state === 'running';
  const [pollError,setPollError] = useState(false);
  useEffect(() => {
    if (!bridge || !token || (job && !jobActive)) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll(accessToken: string) {
      try {
        const {job: next} = await getPriceSheetJob(accessToken,controller.signal);
        if (controller.signal.aborted) return;
        setPollError(false);
        if (next && next.state !== 'pending' && next.state !== 'running') {
          const refreshed = await getPriceLists(accessToken);
          if (controller.signal.aborted) return;
          setData(refreshed);
          setResults(next.results ?? []);
          setJob(next);
          return;
        }
        setJob(next);
        if (!next) return;
      } catch {
        if (controller.signal.aborted) return;
        setPollError(true);
      }
      timer = setTimeout(() => void poll(accessToken),2000);
    }
    void poll(token);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [bridge, token, job?.id, jobActive]);

  const update = async () => {
    if (!token || working || jobActive) return;
    setWorking(true);
    setResults([]);
    setMessage('');
    try {
      const response = await syncMonthlyPriceSheet(token);
      setPollError(false);
      setJob(response.job);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'No se pudo actualizar.');
    } finally { setWorking(false); }
  };
  const versions = data?.versions ?? [];
  const selected = versions.find(version => version.id === versionId) ?? versions[0];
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

  return <section className="space-y-5 rounded-2xl border border-slate-700/80 bg-slate-950 p-5 text-slate-100 shadow-2xl shadow-blue-950/30">
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div><h2 className="text-2xl font-bold tracking-tight">Listas de precios</h2><p className="mt-1 text-sm text-slate-400">Consulta, descarga y gestión de listas publicadas por marca.</p></div>
      {data?.can_sync && <button type="button" disabled={working || jobActive} onClick={() => void update()} className="rounded bg-blue-600 px-4 py-2 disabled:opacity-60">
        {working ? 'Actualizando…' : 'Actualizar'}
      </button>}
    </div>
    <div role="status" className="space-y-1 text-sm">
      {message && <p>{message}</p>}
      {job && <p>{{
        pending: 'Pendiente de ejecución',
        running: 'Actualización en curso',
        success: 'Actualización finalizada',
        error: job.message ?? 'La actualización terminó con errores',
      }[job.state]}</p>}
      {pollError && bridge && <p>No se pudo consultar el estado. Reintentando…</p>}
      {results.length > 0 && <ul>{results.map(result => <li key={result.brand}>
        {result.brand} · {result.status === 'published' ? 'Actualizada' : result.status === 'unchanged' ? 'Sin cambios' : result.message ?? 'Error. Se conservó la última lista válida.'}
      </li>)}</ul>}
    </div>
    {versions.length ? <label className="grid max-w-lg gap-1">
      Lista publicada
      <select value={selected?.id} onChange={event => setVersionId(event.target.value)} className="rounded-lg border border-slate-600 bg-slate-950 px-3 py-2 font-medium shadow-inner">
        {versions.map(version => <option value={version.id} key={version.id}>
          {version.brand} · {version.effective_date.slice(0,10)} · v{version.version_number}
        </option>)}
      </select>
    </label> : data && <p>Todavía no hay listas importadas desde Google Sheets.</p>}
    {options && table && <>
      <div className="grid gap-3 md:grid-cols-4">
        <div className="rounded-xl border border-cyan-500/50 bg-gradient-to-br from-cyan-950/50 to-slate-900 p-4"><div className="text-xs uppercase tracking-wider text-cyan-300">Modelos</div><div className="mt-2 text-3xl font-bold">{options.items.length}</div><div className="text-xs text-slate-400">en esta lista</div></div>
        <div className="rounded-xl border border-violet-500/50 bg-gradient-to-br from-violet-950/50 to-slate-900 p-4"><div className="text-xs uppercase tracking-wider text-violet-300">Tipos de plan</div><div className="mt-2 text-3xl font-bold">{planTypes.length}</div><div className="text-xs text-slate-400">configurados</div></div>
        <div className="rounded-xl border border-fuchsia-500/50 bg-gradient-to-br from-fuchsia-950/50 to-slate-900 p-4"><div className="text-xs uppercase tracking-wider text-fuchsia-300">Cuotas máximas</div><div className="mt-2 text-3xl font-bold">{Math.max(...options.items.map(item => item.total_installments))}</div><div className="text-xs text-slate-400">meses</div></div>
        <div className="rounded-xl border border-emerald-500/50 bg-gradient-to-br from-emerald-950/50 to-slate-900 p-4"><div className="text-xs uppercase tracking-wider text-emerald-300">Estado</div><div className="mt-2 text-xl font-bold text-emerald-300">Publicada</div><div className="text-xs text-slate-400">vigencia {selected?.effective_date.slice(0,10)}</div></div>
      </div>
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-700 bg-slate-900/80 p-3">
        <div className="flex gap-2 overflow-x-auto">{['Todos', ...planTypes].map(type => <button type="button" key={type} onClick={() => setPlanFilter(type)} className={`rounded-lg px-3 py-2 text-xs font-semibold ${planFilter === type ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'}`}>{type}{type === 'Todos' ? ` (${options.items.length})` : ` (${options.items.filter(item => item.plan_type === type).length})`}</button>)}</div>
        <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar modelo…" className="ml-auto min-w-56 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-500" />
      </div>
      <div className="flex gap-3">
        <button type="button" className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 font-semibold hover:bg-slate-700" onClick={() => {
          try { printPriceListPdf(options); } catch (error) { setMessage((error as Error).message); }
        }}>PDF</button>
        <button type="button" className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-2 font-semibold hover:bg-slate-700" onClick={() => {
          try { exportPriceListXlsx(options); } catch { setMessage('No se pudo descargar la lista en Excel.'); }
        }}>XLSX</button>
      </div>
      <div className="overflow-auto rounded-xl border border-slate-700/80">
        <table className="min-w-full border-collapse text-left text-sm">
          <thead className="bg-gradient-to-r from-slate-950 via-slate-900 to-blue-950/40 text-[11px] font-bold uppercase tracking-wider text-slate-300"><tr>{table.headers.map(header => <th scope="col" className="whitespace-nowrap border-b border-blue-500/30 px-4 py-4" key={header}>{header}</th>)}</tr></thead>
          <tbody>{filteredRows.map(({item,row},index) => <tr key={item.id} className={`${index % 2 ? 'bg-slate-800/30' : 'bg-slate-950/20'} transition-colors hover:bg-blue-950/40`}>
            {row.map((value,column) => <td className={`${column === 0 ? 'font-semibold text-white' : 'text-slate-200'} border-b border-slate-800 px-4 py-4 tabular-nums`} key={table.headers[column]}>
              {typeof value === 'number' && column >= 3 ? money.format(value) : value ?? '—'}
            </td>)}
          </tr>)}</tbody>
        </table>
      </div>
    </>}
  </section>;
};
