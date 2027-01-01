import { useState, type FormEvent } from 'react';
import type { CommercialGoalRevision, CommercialGoalTarget } from '../../utils/commercialGoals';

const input = 'rounded border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white';
const button = 'rounded bg-blue-700 px-3 py-2 text-sm font-medium text-white hover:bg-blue-600 disabled:opacity-50';

export function GoalForm({ target, latest, token, periodId, brand, onSaved, onRefresh }: {
  target: CommercialGoalTarget; latest?: CommercialGoalRevision; token: string;
  periodId: string; brand: string; onSaved: () => void; onRefresh: () => void;
}) {

  const [value, setValue] = useState(latest?.value.toString() ?? '');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string>();
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !value.trim()) return;
    setSaving(true);
    setMessage(undefined);
    try {
      const response = await fetch('/api/commercial-goals', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          periodId, brand, recipientId: target.recipient_id, kind: target.kind,
          value: Number(value), expectedRevision: latest?.id ?? null,
        }),
      });
      const payload = await response.json();
      if (!response.ok) {
        setMessage(payload.message || 'No se pudo guardar el objetivo.');
        if (response.status === 409) setConflict(true);
        return;
      }
      onSaved();
    } catch {
      setMessage('No se pudo guardar el objetivo.');
    } finally {
      setSaving(false);
    }
  }
  const [conflict, setConflict] = useState(false);

  return <form className="flex flex-wrap items-end gap-2 py-2" onSubmit={save}>
    <label className="grid gap-1 text-sm text-slate-300">
      {target.kind === 'official_brand' ? brand : target.recipient_name} · Meta
      <input className={input + ' w-24 py-1'} type="number" min="0" max="2147483647" step="1" required
        value={value} onChange={event => setValue(event.target.value)} />
    </label>
    <button className={button + ' py-1'} disabled={saving || conflict || value === latest?.value.toString()}>
      {saving ? 'Guardando…' : 'Guardar'}
    </button>
    {message && <p role="alert" className="text-sm text-red-300">{message}</p>}
    {conflict && <button type="button" className="text-sm text-blue-300 underline" onClick={onRefresh}>Actualizar</button>}
  </form>;
}
