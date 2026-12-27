import React, { useEffect, useRef, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';

type Sale = { client_name?: string; id: string; external_id: string; operation_date: string; brand: string };
type SalesDetails = { alternatePhone: string; contractPlan: string; groupOrder: string; bonus: string; paymentMethod: string };
const emptyDetails: SalesDetails = { alternatePhone: '', contractPlan: '', groupOrder: '', bonus: '', paymentMethod: '' };
type Minute = { sales_details?: Partial<SalesDetails> | null; sales_method: string | null; sales_minute_revision: number };
type Detail = Sale & Partial<Minute> & { client_name: string; model: string | null; subscription_number: string | null; cash_seller_name?: string | null; debit?: string | null; draft_status: 'available' | 'linked' | 'unavailable' | 'conflict' };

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
const clientLabel = (sale: Sale) => sale.client_name?.trim() || 'Cliente sin nombre';

const draftErrors: Record<number, string> = {
  401: 'Tu sesión venció. Volvé a iniciar sesión.',
  403: 'Tu cuenta no tiene permiso para crear el borrador.',
  404: 'La cantada ya no está disponible para vincular.',
  409: 'El Legajo del vínculo existente requiere revisión.',
};

function SalesMinuteDraft({ sale, token, initial, onConfirmed }: { sale: Detail; token: string; initial: Minute; onConfirmed: () => void }) {
  const [saved, setSaved] = useState(initial);
  const [method, setMethod] = useState(initial.sales_method ?? '');
  const [details, setDetails] = useState({ ...emptyDetails, ...initial.sales_details });
  const changed = method !== saved.sales_method || JSON.stringify(details) !== JSON.stringify({ ...emptyDetails, ...saved.sales_details });
  const [feedback, setFeedback] = useState('');
  const [saving, setSaving] = useState(false);
  const [locked, setLocked] = useState(false);
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => () => inFlight.current?.abort(), []);

  const documentsUrl = endpoint + '/documents?id=' + encodeURIComponent(sale.id);
  const [documentVersion, setDocumentVersion] = useState(0);
  const documents = useSaleRead<{ kinds: string[] }>(documentsUrl + '&v=' + documentVersion, token);
  const debit = sale.debit?.trim().normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase();
  const slots = [
    ['dni_front', 'DNI frente'], ['dni_back', 'DNI dorso'],
    ...(debit === 'si' ? [['debit_authorization', 'Medio de pago adherido al débito']] : []),
    ['secured_delivery', 'Entrega asegurada'], ['payment_card', 'Tarjeta con la que pagó'],
    ['email_confirmation', 'Confirmación del mail'],
    ...(details.paymentMethod === 'otro' ? [['payment_receipt', 'Comprobante de pago o transferencia']] : []),
  ];

  async function confirm() {
    if (inFlight.current || locked || changed) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setSaving(true);
    setFeedback('');
    try {
      const response = await fetch(endpoint + '/confirm', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationId: sale.id, revision: saved.sales_minute_revision }),
        signal: controller.signal,
      });
      const result = await response.json();
      if (!response.ok) {
        if ([401, 403, 409].includes(response.status)) setLocked(true);
        throw new Error(result.message || 'No se pudo confirmar la presentación.');
      }
      setLocked(true);
      setFeedback('Presentación confirmada.');
      onConfirmed();
    } catch (error) {
      if (!controller.signal.aborted) setFeedback(error instanceof Error ? error.message : 'No se pudo confirmar la presentación.');
    } finally {
      inFlight.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  async function handleFront(file?: File, kind?: string) {
    if (inFlight.current || locked) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setSaving(true);
    setFeedback('');
    try {
      const url = kind ? documentsUrl + '&kind=' + encodeURIComponent(kind) : endpoint + '/contract-front?id=' + encodeURIComponent(sale.id);
      const response = await fetch(url, {
        method: file ? 'PUT' : 'GET',
        headers: file ? {
          Authorization: 'Bearer ' + token, 'Content-Type': kind ? file.type : 'application/pdf',
          'If-Match': '"' + saved.sales_minute_revision + '"',
        } : { Authorization: 'Bearer ' + token },
        body: file,
        signal: controller.signal,
      });
      if (!response.ok) {
        if ([401, 403, 409].includes(response.status)) setLocked(true);
        const { message } = await response.json();
        throw new Error(message);
      }
      if (file) {
        const { revision } = await response.json();
        setSaved(previous => ({ ...previous, sales_minute_revision: revision }));
        if (kind) setDocumentVersion(value => value + 1);
        setFeedback(kind ? 'Adjunto guardado.' : 'Primera página guardada.');
      } else {
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement('a');
        link.href = url;
        link.download = response.headers.get('Content-Disposition')?.match(/filename="([^"]+)"/)?.[1] ?? 'documento.pdf';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (error) {
      if (!controller.signal.aborted) setFeedback(error instanceof Error ? error.message : 'Error al recuperar el frente.');
    } finally {
      inFlight.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current || locked || !method || !changed) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setSaving(true);
    setFeedback('');
    try {
      const response = await fetch(endpoint, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ operationId: sale.id, salesMethod: method, revision: saved.sales_minute_revision, salesDetails: details }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        if ([401, 403, 404, 409].includes(response.status)) setLocked(true);
        setFeedback(response.status === 409
          ? 'La minuta cambió. Volvé a seleccionar la cantada para recuperar la revisión vigente.'
          : draftErrors[response.status] || 'No se pudo guardar la minuta. Volvé a intentar.');
        return;
      }
      const { data }: { data: Minute } = await response.json();
      if (controller.signal.aborted) return;
      setSaved(data);
      setDetails({ ...emptyDetails, ...data.sales_details });
      setFeedback('Minuta guardada.');
    } catch {
      if (!controller.signal.aborted) setFeedback('No se pudo confirmar el guardado de la minuta.');
    } finally {
      inFlight.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return <form method="post" action={endpoint} aria-labelledby="sales-minute-title" className="space-y-3 border-t border-slate-700 pt-3" onSubmit={save}>
    <h4 id="sales-minute-title" className="font-semibold">Minuta de Ventas · Borrador de revisión</h4>
    <dl className="grid gap-2 sm:grid-cols-2">
      <div><dt>Fecha de la cantada</dt><dd>{sale.operation_date.slice(0, 10)}</dd></div>
      <div><dt>Cliente de la cantada</dt><dd>{sale.client_name}</dd></div>
      <div><dt>Marca</dt><dd>{sale.brand}</dd></div>
      <div><dt>Modelo</dt><dd>{sale.model ?? 'Pendiente de confirmar'}</dd></div>
    </dl>
    <label htmlFor="sales-minute-method" className="block">Forma de venta</label>
    <select id="sales-minute-method" name="salesMethod" required disabled={saving || locked} value={method}
      onChange={event => { setMethod(event.target.value); setFeedback(''); }}
      className="rounded border border-slate-600 bg-slate-900 p-2 text-white">
      <option value="" disabled>Seleccioná la forma confirmada</option>
      <option value="telefonica">Telefónica</option>
      <option value="presencial">Presencial</option>
      <option value="hogar">Hogar</option>
    </select>
    <fieldset disabled={saving || locked} className="grid gap-3 sm:grid-cols-2">
      <label>Teléfono alternativo
        <input className="block rounded bg-slate-900 p-2" type="tel" maxLength={40} value={details.alternatePhone}
          onChange={event => setDetails({ ...details, alternatePhone: event.target.value })} />
      </label>
      <label>Plan
        <select className="block rounded bg-slate-900 p-2" value={details.contractPlan}
          onChange={event => {
            const contractPlan = event.target.value;
            setDetails({ ...details, contractPlan, groupOrder: !contractPlan || contractPlan === 'no_aplica' ? '' : details.groupOrder });
          }}>
          <option value="">Seleccionar</option>
          <option value="subite">Subite</option>
          <option value="reencauce">Reencauce</option>
          <option value="volver_ahorro">Volver al Ahorro</option>
          <option value="no_aplica">No aplica</option>
        </select>
      </label>
      {details.contractPlan && details.contractPlan !== 'no_aplica' && <label>Grupo y orden
        <input className="block rounded bg-slate-900 p-2" type="text" maxLength={40} value={details.groupOrder}
          onChange={event => setDetails({ ...details, groupOrder: event.target.value })} />
      </label>}
      <label>Bonificación
        <select className="block rounded bg-slate-900 p-2" value={details.bonus}
          onChange={event => setDetails({ ...details, bonus: event.target.value })}>
          <option value="">Seleccionar</option>
          <option value="chequera">Chequera de beneficios oficial</option>
          <option value="patentamiento_8">Patentamiento 8%</option>
          <option value="sin_bonificaciones">Sin bonificaciones</option>
        </select>
      </label>
      <label>Medio de pago
        <select className="block rounded bg-slate-900 p-2" value={details.paymentMethod}
          onChange={event => setDetails({ ...details, paymentMethod: event.target.value })}>
          <option value="">Seleccionar</option>
          <option value="efectivo">Efectivo</option>
          <option value="otro">Otro medio de pago</option>
        </select>
      </label>
    </fieldset>
    <button type="submit" disabled={saving || locked || !method || !changed}
      className="rounded bg-blue-700 px-4 py-2 text-white focus-visible:outline focus-visible:outline-blue-300 disabled:opacity-60">
      {saving ? 'Guardando minuta…' : 'Guardar minuta'}
    </button>
    <div className="space-y-2 border-t border-slate-700 pt-3">
      <label className="block">Suscripción (PDF)
        <input className="block" type="file" accept="application/pdf,.pdf" disabled={saving || locked}
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void handleFront(file);
          }} />
      </label>
      <button type="button" disabled={saving || locked} onClick={() => void handleFront()}
        className="rounded border border-slate-600 px-3 py-2">Descargar primera página</button>
    </div>
    <fieldset disabled={saving || locked} className="space-y-2 border-t border-slate-700 pt-3">
      <legend>Documentación</legend>
      {documents.error && <p role="status">{documents.error}</p>}
      {slots.map(([kind, label]) => <div key={kind}>
        <label className="block">{label}
          <input className="block" type="file" accept="application/pdf,image/png,image/jpeg" onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void handleFront(file, kind);
          }} />
        </label>
        {documents.data?.kinds.includes(kind) && <button type="button" onClick={() => void handleFront(undefined, kind)}>
          Descargar {label.toLowerCase()}
        </button>}
      </div>)}
    </fieldset>
    <button type="button" disabled={saving || locked || changed} onClick={() => void confirm()}
      className="rounded bg-emerald-700 px-4 py-2 text-white disabled:opacity-60">Confirmar presentación</button>
    <p role="status">{feedback || (saved.sales_minute_revision > 0 ? 'Revisión guardada.' : '')}</p>
  </form>;
}

function DraftLink({ sale, token, onConfirmed }: { sale: Detail; token: string; onConfirmed: () => void }) {
  const [status, setStatus] = useState(sale.draft_status);
  const [cashSeller, setCashSeller] = useState(sale.cash_seller_name ?? null);
  const [minute, setMinute] = useState<Minute>({
    sales_method: sale.sales_method ?? null,
    sales_details: sale.sales_details,
    sales_minute_revision: sale.sales_minute_revision ?? 0,
  });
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
      const { data }: { data: Minute } = await response.json();
      if (controller.signal.aborted) return;
      setMinute(data);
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
    {status === 'linked' && cashSeller && <p className="text-slate-300">Vendedor del Legajo vinculado: {cashSeller}</p>}
    {status === 'linked' && <SalesMinuteDraft sale={sale} token={token} initial={minute} onConfirmed={onConfirmed} />}
  </div>;
}

function SaleDetail({ id, token, onConfirmed }: { id: string; token: string; onConfirmed: () => void }) {
  const { data, error } = useSaleRead<Detail>(endpoint + '?id=' + encodeURIComponent(id), token);
  if (!data) return <p role="status">{error || 'Cargando detalle…'}</p>;
  return <section aria-label="Detalle de la cantada" className="rounded border border-slate-700 p-4">
    <h3 className="font-semibold">{clientLabel(data)}</h3>
    <p>{data.operation_date.slice(0, 10)} · {data.brand}</p>
    {data.model && <p>Modelo: {data.model}</p>}
    {data.subscription_number && <p>Suscripción: {data.subscription_number}</p>}
    <DraftLink sale={data} token={token} onConfirmed={onConfirmed} />
  </section>;
}

export function SaleOptions({ rows, search, select }: { rows: Sale[]; search: string; select: (id: string) => void }) {
  const term = search.trim().toLocaleLowerCase();
  const matches = rows.filter(row => [clientLabel(row), row.brand, row.operation_date.slice(0, 10)].some(value => value.toLocaleLowerCase().includes(term)));
  if (!rows.length) return <p role="status">No hay borradores en tu equipo. Iniciá uno desde OP Cantadas.</p>;
  if (!matches.length) return <p role="status">Sin coincidencias para la búsqueda.</p>;
  return <ul className="max-h-72 overflow-y-auto divide-y divide-slate-700">{matches.map(row =>
    <li key={row.id}><button type="button" className="w-full p-2 text-left hover:bg-slate-800" onClick={() => select(row.id)}>
      {clientLabel(row)} · {row.brand} · {row.operation_date.slice(0, 10)}
    </button></li>)}</ul>;
}

function Selector({ token, initialId }: { token: string; initialId?: string }) {
  const [refresh, setRefresh] = useState(0);
  const { data, error } = useSaleRead<Sale[]>(endpoint + '?view=drafts&v=' + refresh, token);
  const confirmed = useSaleRead<Array<Sale & { confirmed_at: string }>>(endpoint + '?view=confirmed&v=' + refresh, token);
  const [search, setSearch] = useState('');
  const [id, setId] = useState(initialId ?? '');
  return <section className="space-y-3 rounded-xl border border-slate-800 bg-slate-900 p-5 text-sm">
    <details open={!initialId} className="space-y-3">
    <summary className="cursor-pointer font-semibold">Borradores de Presentaciones</summary>
    <label className="block">Buscar por cliente, marca o fecha
      <input type="search" value={search} onChange={event => { setSearch(event.target.value); setId(''); }}
        className="mt-1 block w-full rounded border border-slate-700 bg-slate-950 p-2" />
    </label>
    {data ? <SaleOptions rows={data} search={search} select={setId} /> : <p role="status">{error || 'Cargando ventas…'}</p>}
    </details>
    <details className="space-y-3">
      <summary className="cursor-pointer font-semibold">Presentadas confirmadas</summary>
      {confirmed.error && <p role="status">{confirmed.error}</p>}
      {confirmed.data?.length === 0 && <p>Todavía no hay presentaciones confirmadas en tu equipo.</p>}
      {confirmed.data && <ul className="max-h-72 overflow-y-auto divide-y divide-slate-700">
        {confirmed.data.map(sale => <li key={sale.id} className="py-2">
          {clientLabel(sale)} · {sale.brand} · {new Date(sale.confirmed_at).toLocaleDateString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' })}
        </li>)}
      </ul>}
    </details>
    {id && <SaleDetail key={id} id={id} token={token} onConfirmed={() => setRefresh(value => value + 1)} />}
  </section>;
}

export function PresentationSaleSelector({ initialId }: { initialId?: string }) {
  const { session } = useAuth();
  return session ? <Selector key={session.user.id} token={session.access_token} initialId={initialId} /> : null;
}
