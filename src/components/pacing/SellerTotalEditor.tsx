import { useState, type FormEvent } from 'react';

export function SellerTotalEditor({ periodId, sellerId, token, revision, value, onClose, onSaved }: {
  periodId: string; sellerId: string; token: string; revision: string | null; value?: number;
  onClose: () => void; onSaved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const value = Number(new FormData(event.currentTarget).get('goal'));
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/commercial-goals', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ periodId, recipientId: sellerId, kind: 'assigned_seller',
          brand: '__seller_total__', value, expectedRevision: revision }),
      });
      if (!response.ok) throw new Error((await response.json()).message || 'No se pudo guardar la meta.');
      onSaved();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'No se pudo guardar la meta.');
    } finally {
      setBusy(false);
    }
  }
  return <form onSubmit={save} className="flex flex-wrap justify-end gap-2">
    <input aria-label="Meta de ventas" name="goal" type="number" required min={0} max={2147483647}
      defaultValue={value} className="w-20 rounded bg-slate-950 px-2" autoFocus />
    <button disabled={busy}>Guardar</button>
    <button type="button" disabled={busy} onClick={onClose}>Cancelar</button>
    {error && <p role="alert">{error}</p>}
  </form>;
}
