import { protectWrite } from './directorySync';
import { useEffect, useRef, useState } from 'react';
import { Layers, X } from 'lucide-react';

type Review = {
  token: string; count: number; destination?: string;
  rows: { id: string; name: string; parent: string | null; notice: boolean;
    manual: boolean; dependents: number; changes: boolean }[];
};
type Props = {
  ids: string[]; token: string; canTerminate: boolean;
  supervisors: { id: string; full_name: string; app_role_mapping?: string | null }[];
  stage: (rows: Review['rows'], destination?:string) => (ok:boolean) => void;
  clear: () => void; close: () => void; applied: (message: string) => void;
};
const field = 'min-w-0 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white';
const primary = 'rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50';

export function BulkStaffActions({ ids, token, canTerminate, supervisors, stage, clear, close, applied }: Props) {
  const [action, setAction] = useState<'transfer' | 'terminate'>('transfer');
  const [destination, setDestination] = useState('');
  const [date, setDate] = useState('');
  const [reason, setReason] = useState('');
  const [review, setReview] = useState<Review>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef(0);
  const terminate = action === 'terminate';
  const choices = supervisors.filter(row => row.app_role_mapping === 'supervisor' && !ids.includes(row.id));
  const ready = ids.length > 0 && (terminate ? canTerminate && date && reason.trim() : choices.some(row => row.id === destination));
  const selection = ids.join(',');
  useEffect(() => {
    request.current++;
    setReview(undefined); setConfirmed(false); setError(''); setBusy(false);
  }, [selection, token]);
  useEffect(() => {
    if (review) dialog.current?.showModal();
    else dialog.current?.close();
  }, [review]);
  const back = () => { setReview(undefined); setConfirmed(false); };

  async function send(apply: boolean) {
    if (!ready || busy || (apply && (!review || (terminate && !confirmed)))) return;
    const revision = ++request.current;
    let finish: ((ok:boolean) => void) | undefined;
    setBusy(true); setError('');
    try {
      const submit = () => fetch('/api/resource-update', {
        method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ bulk: { ids, action, destination, reason, date,
          step: apply ? 'apply' : 'preview', token: review?.token, confirmTermination: confirmed } }),
      });
      if (apply && review) {
        finish = stage(review.rows.filter(row => row.changes), terminate ? undefined : destination);
        dialog.current?.close();
      }
      const response = await (apply ? protectWrite(submit) : submit());
      const result = await response.json();
      finish?.(response.ok && result.success);
      finish = undefined;
      if (request.current !== revision) return;
      if (!response.ok || !result.success) {
        back(); setError(result.message || 'Actualizá la selección y volvé a revisar.'); return;
      }
      if (!apply) { setReview(result); return; }
      back();
      applied(terminate ? 'Bajas registradas: ' + result.count : 'Cambios de responsable registrados: ' + result.count);
    } catch {
      finish?.(false);
      if (request.current === revision) {
        back(); setError('No se pudo verificar el resultado. Actualizá Legajos antes de volver a intentar.');
      }
    } finally { if (request.current === revision) setBusy(false); }
  }

  return <section aria-label="Acciones masivas" className="space-y-3 rounded-xl border border-indigo-500/50 bg-slate-900 p-4">
    <div className="flex flex-wrap items-center gap-3">
      <Layers className="h-5 w-5 text-indigo-300" />
      <strong className="text-white">{ids.length} seleccionados</strong>
      <button disabled={busy || !ids.length} onClick={clear} className="text-xs text-indigo-300 disabled:opacity-50">Limpiar selección</button>
      <button disabled={busy} aria-label="Cerrar acciones masivas" onClick={close} className="ml-auto p-1"><X className="h-5 w-5"/></button>
    </div>
    <p className="text-xs text-slate-400">Marcá los legajos activos en la tabla. La selección se conserva entre páginas y filtros.</p>
    <fieldset disabled={busy} className="flex min-w-0 flex-wrap items-end gap-3 text-sm">
      <label className="grid gap-1">Acción
        <select className={field} value={action} onChange={e => {
          setAction(e.target.value === 'terminate' ? 'terminate' : 'transfer'); setReason(''); setError('');
        }}>
          <option value="transfer">Cambiar responsable</option>
          {canTerminate && <option value="terminate">Dar de baja</option>}
        </select>
      </label>
      {terminate ? <label className="grid gap-1">Fecha efectiva
        <input type="date" required className={field} value={date} onChange={e => setDate(e.target.value)} />
      </label> : <label className="grid min-w-0 gap-1">Nuevo responsable
        <select className={field} value={destination} onChange={e => setDestination(e.target.value)}>
          <option value="">Elegí un supervisor activo</option>
          {choices.map(row => <option key={row.id} value={row.id}>{row.full_name}</option>)}
        </select>
      </label>}
      <label className="grid min-w-0 flex-1 basis-48 gap-1">{terminate ? 'Motivo obligatorio' : 'Motivo opcional'}
        <input className={field} required={terminate} maxLength={2000} value={reason} onChange={e => setReason(e.target.value)} />
      </label>
      <button className={primary} disabled={!ready} onClick={() => void send(false)}>{busy ? 'Procesando…' : 'Revisar cambios'}</button>
    </fieldset>
    {error && <p role="alert" className="text-sm text-amber-300">{error}</p>}
    <dialog ref={dialog} onCancel={e => { e.preventDefault(); if (!busy) back(); }} aria-labelledby="bulk-title"
      className="m-auto max-h-[90dvh] w-[min(94vw,38rem)] overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-5 text-slate-100 backdrop:bg-slate-950/80">
      {review && <div className="space-y-4">
        <h3 id="bulk-title" className="text-lg font-semibold">{terminate ? 'Revisar bajas' : 'Revisar cambio de responsable'}</h3>
        <p className="text-sm">{review.count} cambios de {review.rows.length} seleccionados · {terminate
          ? 'Fecha efectiva ' + date.split('-').reverse().join('/') : 'Destino: ' + review.destination}</p>
        {reason.trim() && <p className="break-words text-sm text-slate-300">Motivo: {reason.trim()}</p>}
        <ul className="max-h-64 divide-y divide-slate-800 overflow-y-auto rounded-lg bg-slate-950 px-3 text-sm">
          {review.rows.map(row => <li key={row.id} className="py-3">
            <strong>{row.name}</strong>
            <p className="text-slate-300">{terminate ? 'Activo → Baja operativa' : (row.parent || 'Sin responsable') +
              (row.changes ? ' → ' + review.destination : ' · Sin cambios')}</p>
            {row.manual && !terminate && <p className="text-indigo-300">Conserva su gerencia manual.</p>}
            {row.notice && <p className="text-amber-300">Tiene un aviso de baja abierto. El aviso seguirá sin cambios.</p>}
            {row.dependents > 0 && <p className="text-amber-300">{row.dependents} personas a cargo fuera de la selección. Revisá el impacto en la estructura.</p>}
          </li>)}
        </ul>
        {terminate && <label className="flex items-start gap-2 text-sm text-amber-200">
          <input type="checkbox" className="mt-1" checked={confirmed} disabled={busy} onChange={e => setConfirmed(e.target.checked)}/>
          Confirmo la baja operativa inmediata de los {review.count} legajos con la fecha indicada. Se conservan el historial y las ventas. No se modifican Avisos ni Fox.
        </label>}
        <div className="flex flex-wrap justify-end gap-3">
          <button className={field} disabled={busy} onClick={back}>Volver</button>
          <button disabled={busy || (terminate && !confirmed)} className={terminate
            ? 'rounded-lg bg-red-700 px-4 py-2 font-semibold text-white disabled:opacity-40' : primary}
            onClick={() => void send(true)}>{busy ? 'Aplicando…' : terminate ? 'Confirmar bajas' : 'Aplicar cambios'}</button>
        </div>
      </div>}
    </dialog>
  </section>;
}
