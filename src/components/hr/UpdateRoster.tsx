import React, { useEffect, useRef, useState } from 'react';
import type { BatchRow, BatchSummary } from '../../../api/lib/roster-batch-plan';
import { parseRosterWorkbook } from './parseRosterWorkbook';

type Source = { rows: BatchRow[]; fileHash: string };
type Preview = { source: Source; summary: BatchSummary; token: string };
const counts = {
  hires: 'Altas', updates: 'Actualizaciones', reactivations: 'Reactivaciones', departures: 'Bajas',
  unchanged: 'Sin cambios', protected: 'Ausentes con cuenta protegida', excluded: 'Fuera del alcance',
} as const;

export function UpdateRoster({ accessToken, onApplied }: { accessToken: string; onApplied: () => void }) {
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const pending = useRef(false);

  useEffect(() => {
    setPreview(undefined);
    setStatus('');
    setError('');
    setBusy(false);
    pending.current = false;
    return () => { sequence.current++; };
  }, [accessToken]);

  async function send(action: 'batch-preview' | 'batch-confirm', source: Source, choice?: string) {
    const response = await fetch('/api/hr-import', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...source, choice }),
    });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.message || 'La nómina no pudo procesarse.');
    return result.data as { summary: BatchSummary; token: string };
  }

  async function inspect(file?: File) {
    if (!file || pending.current) return;
    const request = ++sequence.current;
    setPreview(undefined);
    setError('');
    setStatus('Revisando la nómina…');
    setBusy(true);
    pending.current = true;
    try {
      const contents = await file.arrayBuffer();
      const { reviewRows: rows } = parseRosterWorkbook(contents, true);
      const hash = await crypto.subtle.digest('SHA-256', contents);
      const fileHash = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, '0')).join('');
      const source = { rows, fileHash };
      const result = await send('batch-preview', source);
      if (request === sequence.current) {
        setPreview({ source, ...result });
        setStatus('');
      }
    } catch (cause) {
      if (request === sequence.current) {
        setStatus('');
        setError(cause instanceof Error ? cause.message : 'No se pudo revisar la nómina.');
      }
    } finally {
      if (request === sequence.current) { setBusy(false); pending.current = false; }
    }
  }

  async function confirm() {
    if (!preview || pending.current || preview.summary.errors.length) return;
    const request = ++sequence.current;
    pending.current = true;
    setBusy(true);
    setError('');
    setStatus('Actualizando la nómina…');
    try {
      await send('batch-confirm', preview.source, preview.token);
      if (request === sequence.current) {
        setPreview(undefined);
        setStatus('Nómina actualizada.');
        onApplied();
      }
    } catch (cause) {
      if (request === sequence.current) {
        setPreview(undefined);
        setStatus('');
        setError(cause instanceof Error ? cause.message : 'No se pudo confirmar la actualización.');
      }
    } finally {
      if (request === sequence.current) { setBusy(false); pending.current = false; }
    }
  }

  const summary = preview?.summary;
  const errorsByMessage = new Map<string, number[]>();
  for (const { message, line } of summary?.errors ?? []) {
    const lines = errorsByMessage.get(message) ?? [];
    if (line) lines.push(line);
    errorsByMessage.set(message, lines);
  }
  return <form className="space-y-3 rounded border border-slate-700 p-3 text-sm"
    aria-labelledby="roster-batch-title" action="/api/hr-import" method="post"
    onSubmit={event => { event.preventDefault(); void confirm(); }}>
    <h4 id="roster-batch-title" className="font-semibold text-white">Actualizar nómina</h4>
    <p id="roster-batch-scope">El archivo debe contener la nómina activa completa de NAVE.Plan. La nómina Convencional queda excluida.</p>
    <label>Archivo Excel de nómina completa <input name="roster-workbook" type="file" accept=".xlsx,.xls" disabled={busy}
      aria-describedby="roster-batch-scope" onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        void inspect(file);
      }} /></label>
    {status && <p role="status">{status}</p>}
    {error && <p role="alert">{error}</p>}
    {summary && <section aria-label="Resumen de actualización">
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {Object.entries(counts).map(([key, label]) =>
          <div key={key}><dt>{label}</dt><dd>{summary[key as keyof typeof counts]}</dd></div>)}
        <div><dt>Errores bloqueantes</dt><dd>{summary.errors.length}</dd></div><div><dt>Incompletos</dt><dd>{summary.incomplete.length}</dd></div>
      </dl>
      {summary.errors.length > 0 && <ul className="my-3 list-disc pl-5" aria-label="Errores que impiden actualizar">
        {[...errorsByMessage].map(([message, lines]) =>
          <li key={message}>{message}{lines.length > 0 && ' · Filas ' + lines.join(', ')}</li>)}
      </ul>}
      {summary.incomplete.length > 0 && <details className="my-3">
        <summary>Legajos incompletos que quedan pendientes ({summary.incomplete.length})</summary>
        <ul className="list-disc pl-5">{summary.incomplete.map(({ line, message }) =>
          <li key={line}>Fila {line} · {message}</li>)}</ul>
      </details>}
      <button type="submit" disabled={busy || summary.errors.length > 0 ||
        !(summary.hires + summary.updates + summary.reactivations + summary.departures)}
        className="mt-3 rounded bg-indigo-600 px-3 py-2 font-semibold text-white disabled:bg-slate-700">
        Confirmar actualización de nómina completa
      </button>
    </section>}
  </form>;
}
