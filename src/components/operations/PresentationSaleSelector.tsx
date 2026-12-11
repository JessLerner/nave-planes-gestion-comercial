import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';

type Sale = { id: string; external_id: string; operation_date: string; brand: string };
type Detail = Sale & { client_name: string; model: string | null; subscription_number: string | null; draft_status: 'available' | 'linked' | 'unavailable' | 'conflict' };

function useSaleRead<T>(url: string, token: string) {
  const [result, setResult] = useState<{ data?: T; error?: string }>({});
  useEffect(() => {
    const controller = new AbortController();
    setResult({});
    async function read() {
      try {
        const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
        const payload = await response.json();
        if (!response.ok) throw new Error(response.status === 404 ? 'Venta no disponible.' : payload.message || 'No se pudo consultar la selección.');
        if (!controller.signal.aborted) setResult({ data: payload.data });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ error: error instanceof Error ? error.message : 'Error de consulta.' });
      }
    }
    void read();
    return () => controller.abort();
  }, [url, token]);
  return result;
}

const endpoint = '/api/presentation-sales';
const sourceId = (sale: Sale) => sale.external_id.slice('app_control_operaciones:id_ventas:'.length);

const draftErrors: Record<number, string> = {
  401: 'Tu sesión venció. Volvé a iniciar sesión.',
  403: 'Tu cuenta no tiene permiso para crear el borrador.',
  404: 'La cantada ya no está disponible para vincular.',
  409: 'El Legajo del vínculo existente requiere revisión.',
};

function DraftLink({ sale, token }: { sale: Detail; token: string }) {
  const [status, setStatus] = useState(sale.draft_status);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => () => inFlight.current?.abort(), []);

  async function createDraft() {
    if (inFlight.current || status !== 'available') return;
    const controller = new AbortController();
    inFlight.current = controller;
    setPending(true);
    setError('');
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationId: sale.id }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        const message = draftErrors[response.status];
        if (message) setStatus('unavailable');
        setError(message || 'No se pudo guardar el borrador. Volvé a intentar.');
        return;
      }
      setStatus('linked');
    } catch {
      if (!controller.signal.aborted) setError('No se pudo confirmar el borrador. Volvé a intentar.');
    } finally {
      inFlight.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return <div className="mt-4 space-y-2">
    {status === 'available' && <button type="button" disabled={pending} onClick={() => void createDraft()}
      className="rounded bg-blue-700 px-4 py-2 text-white hover:bg-blue-600 focus-visible:outline focus-visible:outline-blue-300 disabled:opacity-60">
      {pending ? 'Guardando borrador…' : 'Crear borrador'}
    </button>}
    <div role="status">
      {status === 'linked' && 'Borrador vinculado a la cantada.'}
      {status === 'conflict' && 'El Legajo del vínculo existente requiere revisión.'}
      {status === 'unavailable' && !error && 'La cantada requiere un Legajo activo para crear el borrador.'}
      {error}
    </div>
  </div>;
}

function SaleDetail({ id, token }: { id: string; token: string }) {
  const { data, error } = useSaleRead<Detail>(endpoint + '?id=' + encodeURIComponent(id), token);
  if (!data) return <p role="status">{error || 'Cargando detalle…'}</p>;
  return <section aria-label="Detalle de la cantada" className="rounded border border-slate-700 p-4">
    <h3 className="font-semibold">Venta {sourceId(data)}</h3>
    <p>{data.operation_date.slice(0, 10)} · {data.brand}</p>
    <p>Cliente: {data.client_name}</p>
    {data.model && <p>Modelo: {data.model}</p>}
    {data.subscription_number && <p>Suscripción: {data.subscription_number}</p>}
    <DraftLink sale={data} token={token} />
  </section>;
}

export function SaleOptions({ rows, search, select }: { rows: Sale[]; search: string; select: (id: string) => void }) {
  const term = search.trim().toLocaleLowerCase();
  const matches = rows.filter(row => [sourceId(row), row.brand, row.operation_date.slice(0, 10)].some(value => value.toLocaleLowerCase().includes(term)));
  if (!rows.length) return <p role="status">No hay ventas cantadas elegibles en tu equipo.</p>;
  if (!matches.length) return <p role="status">Sin coincidencias para la búsqueda.</p>;
  return <ul className="max-h-72 overflow-y-auto divide-y divide-slate-700">{matches.map(row =>
    <li key={row.id}><button type="button" className="w-full p-2 text-left hover:bg-slate-800" onClick={() => select(row.id)}>
      {sourceId(row)} · {row.brand} · {row.operation_date.slice(0, 10)}
    </button></li>)}</ul>;
}

function Selector({ token }: { token: string }) {
  const { data, error } = useSaleRead<Sale[]>(endpoint, token);
  const [search, setSearch] = useState('');
  const [id, setId] = useState('');
  return <section className="space-y-3 rounded-xl border border-slate-800 bg-slate-900 p-5 text-sm">
    <h2 className="font-semibold">Seleccionar venta cantada de Parte Diario</h2>
    <label className="block">Buscar por ID Venta, marca o fecha
      <input type="search" value={search} onChange={event => { setSearch(event.target.value); setId(''); }}
        className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 p-2" />
    </label>
    {data ? <SaleOptions rows={data} search={search} select={setId} /> : <p role="status">{error || 'Cargando ventas…'}</p>}
    {id && <SaleDetail key={id} id={id} token={token} />}
  </section>;
}

export function PresentationSaleSelector() {
  const { session } = useAuth();
  return session ? <Selector key={session.user.id} token={session.access_token} /> : null;
}
