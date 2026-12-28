import { useEffect, useRef, useState } from 'react';
import { getSupabaseClient } from '../../auth/supabase';

type Staff = { id: string; name: string; legajo: string; team: string };
type Status = 'proposed' | 'pending' | 'confirmed' | 'blocked';
type ReviewRow = {
  key: string; period: string; alias: string; teams: string[]; count: number;
  firstDate: string; lastDate: string; staffId: string | null; status: Status; reason: string | null;
};
type ReviewData = { roster: Staff[]; historicalRoster?: Staff[]; rows: ReviewRow[]; skipped: number };
type Choice = { key: string; staffId: string };
type Filter = 'all' | Status;

const endpoint = '/api/seller-source-review';
const labels: Record<Status, string> = {
  proposed: 'Propuesta', pending: 'Pendiente', confirmed: 'Confirmada', blocked: 'Incidencia',
};
const months = new Intl.DateTimeFormat('es-AR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const fieldClass = 'rounded border border-slate-600 bg-slate-950 px-2 py-1.5 text-sm text-slate-100';
const primaryClass = 'rounded bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50';
const editable = (row: ReviewRow) => row.status === 'proposed' || row.status === 'pending';
const searchKey = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

class ReviewRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function requestReview<T>(options: RequestInit = {}): Promise<T> {
  const client = await getSupabaseClient();
  const session = (await client?.auth.getSession())?.data.session;
  if (!session) throw new ReviewRequestError('Iniciá sesión para revisar las equivalencias.', 401);
  const response = await fetch(endpoint, {
    ...options,
    cache: 'no-store',
    headers: { Authorization: 'Bearer ' + session.access_token, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.success !== true) {
    throw new ReviewRequestError(
      typeof payload?.message === 'string' ? payload.message : 'No se pudo consultar o guardar la revisión.',
      response.status,
    );
  }
  return payload as T;
}

export function SellerSourceReview() {
  const [data, setData] = useState<ReviewData | null>(null);
  const [period, setPeriod] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [staffChoices, setStaffChoices] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<string[]>([]);
  const [review, setReview] = useState<Choice[] | null>(null);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [notice, setNotice] = useState('');
  const savingRef = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const result = await requestReview<ReviewData>({ signal: controller.signal });
        if (controller.signal.aborted) return;
        setData(result);
        setPeriod(current => result.rows.some(row => row.period === current)
          ? current : result.rows.map(row => row.period).sort().at(-1) ?? '');
      } catch (error) {
        if (!controller.signal.aborted) {
          setLoadError(error instanceof ReviewRequestError ? error.message : 'No se pudieron cargar las equivalencias.');
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [revision]);

  const roster = data?.roster ?? [];
  const staffById = new Map([...roster, ...(data?.historicalRoster ?? [])].map(staff => [staff.id, staff]));
  const periods = [...new Set(data?.rows.map(row => row.period) ?? [])].sort().reverse();
  const monthRows = data?.rows.filter(row => row.period === period) ?? [];
  const assignment = (row: ReviewRow) => Object.hasOwn(staffChoices, row.key) ? staffChoices[row.key] : row.staffId ?? '';
  const term = searchKey(search);
  const visibleRows = monthRows.filter(row => {
    if (filter !== 'all' && filter !== row.status) return false;
    const staff = staffById.get(assignment(row));
    return !term || [row.alias, ...row.teams, staff?.name, staff?.legajo, staff?.team]
      .some(value => value && searchKey(value).includes(term));
  });
  const chosen = monthRows.filter(row => editable(row) && selected.includes(row.key) && staffById.has(assignment(row)))
    .map(row => ({ key: row.key, staffId: assignment(row) }));
  const controlsDisabled = loading || saving || review !== null;
  const rowByKey = new Map(monthRows.map(row => [row.key, row]));

  function clearChoices() {
    setSelected([]);
    setStaffChoices({});
    setReview(null);
  }

  function reload() {
    clearChoices();
    setLoading(true);
    setLoadError('');
    setRevision(previous => previous + 1);
  }

  async function confirm() {
    if (!review?.length || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError('');
    setNotice('');
    try {
      const { confirmed } = await requestReview<{ confirmed: number }>({
        method: 'POST',
        body: JSON.stringify({ period, choices: review }),
      });
      setNotice(`Equivalencias confirmadas: ${confirmed}.`);
      reload();
    } catch (error) {
      setSaveError(error instanceof ReviewRequestError ? error.message : 'No se pudo comprobar el guardado. Revisá el estado actualizado antes de reintentar.');
      if (!(error instanceof ReviewRequestError) || error.status === 409 || error.status >= 500) reload();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-slate-700 bg-slate-900 p-4" aria-labelledby="seller-review-heading">
      <h3 id="seller-review-heading" className="font-semibold text-slate-100">Equivalencias de Parte Diario</h3>
      {loadError && <p role="alert" className="text-sm text-red-300">{loadError}</p>}
      {saveError && <p role="alert" className="text-sm text-red-300">{saveError}</p>}
      <p role="status" className="text-sm text-slate-200">{loading ? 'Cargando equivalencias…' : notice}</p>
      {loadError && <button type="button" onClick={reload} className={fieldClass}>Volver a cargar</button>}
      {!loading && !loadError && !periods.length && <p className="text-sm text-slate-300">No hay referencias para revisar.</p>}
      {!loading && !loadError && data && data.skipped > 0 && (
        <p className="text-sm text-amber-200">Ventas fuera de revisión: {data.skipped}.</p>
      )}
      {!loading && !loadError && periods.length > 0 && <>
        <div className="flex flex-wrap items-end gap-3 text-sm text-slate-200">
          <label className="grid gap-1">Mes
            <select className={fieldClass} value={period} disabled={controlsDisabled} onChange={event => {
              setPeriod(event.target.value);
              clearChoices();
              setSaveError('');
              setNotice('');
            }}>
              {periods.map(value => <option key={value} value={value}>{months.format(new Date(value + '-01T00:00:00Z'))}</option>)}
            </select>
          </label>
          <label className="grid min-w-48 flex-1 gap-1">Buscar
            <input type="search" className={fieldClass} value={search} disabled={controlsDisabled}
              onChange={event => setSearch(event.target.value)} placeholder="Vendedor, Legajo o equipo" />
          </label>
          <label className="grid gap-1">Estado
            <select className={fieldClass} value={filter} disabled={controlsDisabled}
              onChange={event => setFilter(event.target.value as Filter)}>
              <option value="all">Todos</option>
              {(Object.keys(labels) as Status[]).map(value => <option key={value} value={value}>{labels[value]}</option>)}
            </select>
          </label>
        </div>
        <p className="text-sm text-slate-300">
          {monthRows.reduce((sum, row) => sum + row.count, 0)} ventas · {monthRows.length} referencias · {chosen.length} elegidas
        </p>
        {visibleRows.length === 0 ? <p className="text-sm text-slate-300">No hay referencias con estos filtros.</p> : (
          <div role="region" aria-label="Referencias del mes" tabIndex={0}
            className="max-h-[32rem] overflow-auto rounded border border-slate-700 focus-visible:outline focus-visible:outline-blue-300">
            <table className="w-full min-w-[46rem] border-separate border-spacing-0 text-left text-sm text-slate-100">
              <thead className="sticky top-0 z-10 bg-slate-800">
                <tr>{['Vendedor y equipo de origen', 'Ventas', 'Legajo oficial y equipo vigente', 'Estado', 'Elegir'].map(title =>
                  <th key={title} scope="col" className="px-3 py-2">{title}</th>)}</tr>
              </thead>
              <tbody>{visibleRows.map(row => {
                const staffId = assignment(row);
                const staff = staffById.get(staffId);
                const canEdit = editable(row);
                return (
                  <tr key={row.key} className="align-top">
                    <th scope="row" className="sticky left-0 border-t border-slate-700 bg-slate-900 px-3 py-2 font-medium">
                      {row.alias}
                      <span className="block text-xs font-normal text-slate-300">{row.teams.join(', ') || 'Sin equipo de origen'}</span>
                    </th>
                    <td className="border-t border-slate-700 px-3 py-2">
                      {row.count}
                      <div className="whitespace-nowrap text-xs text-slate-300">
                        {row.firstDate}{row.lastDate !== row.firstDate ? ' a ' + row.lastDate : ''}
                      </div>
                    </td>
                    <td className="border-t border-slate-700 px-3 py-2">
                      {canEdit && <select aria-label={'Legajo para ' + row.alias} className={fieldClass + ' max-w-64'}
                        value={staff ? staffId : ''} disabled={controlsDisabled} onChange={event => {
                          const value = event.target.value;
                          setStaffChoices(current => ({ ...current, [row.key]: value }));
                          setSelected(current => current.filter(key => key !== row.key));
                        }}>
                        <option value="">Sin asignar</option>
                        {roster.map(person => <option key={person.id} value={person.id}>{person.name} · {person.legajo}</option>)}
                      </select>}
                      {!canEdit && <span>{staff ? staff.name + ' · ' + staff.legajo : 'Sin datos del Legajo'}</span>}
                      {staff && <div className="mt-1 text-xs text-slate-300">{staff.team || 'Sin equipo vigente'}</div>}
                    </td>
                    <td className="max-w-52 border-t border-slate-700 px-3 py-2">
                      <span className={row.status === 'confirmed' ? 'text-emerald-300' : row.status === 'blocked' ? 'text-amber-200' : ''}>{labels[row.status]}</span>
                      {row.reason && <div className="text-xs text-slate-300">{row.reason}</div>}
                    </td>
                    <td className="border-t border-slate-700 px-3 py-2">
                      {canEdit && <input type="checkbox" aria-label={'Elegir ' + row.alias}
                        checked={selected.includes(row.key)} disabled={controlsDisabled || !staff}
                        onChange={event => {
                          const checked = event.target.checked;
                          setSelected(current => checked ? [...current, row.key] : current.filter(key => key !== row.key));
                        }} />}
                    </td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
        {!review && <button type="button" className={primaryClass} disabled={!chosen.length || saving}
          onClick={() => { setSaveError(''); setReview(chosen); }}>Revisar selección ({chosen.length})</button>}
        {review && <form aria-labelledby="seller-review-confirm" className="space-y-3 rounded border border-slate-600 p-3"
          onSubmit={event => { event.preventDefault(); void confirm(); }}>
          <h4 id="seller-review-confirm" className="font-semibold text-slate-100" tabIndex={-1}
            ref={element => { element?.focus(); }}>
            Confirmar equivalencias de {months.format(new Date(period + '-01T00:00:00Z'))}
          </h4>
          <ul className="list-disc space-y-1 pl-5 text-sm text-slate-200">
            {review.map(choice => {
              const staff = staffById.get(choice.staffId);
              return <li key={choice.key}>{rowByKey.get(choice.key)?.alias} → {staff?.name} · {staff?.legajo}</li>;
            })}
          </ul>
          <p className="text-sm text-slate-300">Las otras referencias conservarán su estado.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={fieldClass} disabled={saving} onClick={() => setReview(null)}>Volver a la selección</button>
            <button type="submit" className={primaryClass} disabled={saving}>
              {saving ? 'Confirmando…' : `Confirmar ${review.length} equivalencias`}
            </button>
          </div>
        </form>}
      </>}
    </section>
  );
}
