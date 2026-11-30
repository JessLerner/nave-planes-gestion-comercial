import { useEffect, useState, type FormEvent } from 'react';
import { getSupabaseClient } from '../../auth/supabase';

type ReviewBatch = {
  id: string;
  label: string;
  plan_count: number;
  conventional_count: number;
  confirmed_at: string | null;
};

const dateTime = new Intl.DateTimeFormat('es-AR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Argentina/Buenos_Aires',
});

export function SellerSourceReview() {
  const [batches, setBatches] = useState<ReviewBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const client = await getSupabaseClient();
        if (!client) throw new Error();
        const { data, error } = await client.rpc('list_seller_source_review_batches');
        if (error) throw error;
        if (active) setBatches(data ?? []);
      } catch {
        if (active) setError('No se pudieron consultar los lotes con esta sesión.');
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, []);

  async function confirm(event: FormEvent<HTMLFormElement>, batch: ReviewBatch) {
    event.preventDefault();
    if (confirming || batch.confirmed_at) return;
    setConfirming(batch.id);
    setError('');
    setNotice('');
    try {
      const client = await getSupabaseClient();
      if (!client) throw new Error();
      const { data, error } = await client.rpc('confirm_seller_source_review_batch', { p_batch_id: batch.id });
      if (error || typeof data !== 'string') throw error ?? new Error();
      setBatches(previous => previous.map(row => row.id === batch.id ? { ...row, confirmed_at: data } : row));
      setNotice('Equivalencias confirmadas. La carga de ventas se autoriza por separado.');
    } catch {
      setError('No se pudo confirmar el lote. Volvé a abrir esta sección para consultar su estado antes de reintentar.');
    } finally {
      setConfirming(null);
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-slate-700 bg-slate-900 p-4">
      <h3 className="font-semibold text-slate-100">Equivalencias de Parte Diario</h3>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <p role="status" className="text-sm text-slate-200">{loading ? 'Cargando lotes…' : notice}</p>
      {!loading && !error && batches.length === 0 && <p className="text-sm text-slate-300">No hay lotes preparados.</p>}
      {batches.map(batch => (
        <form key={batch.id} onSubmit={event => void confirm(event, batch)}
          className="space-y-2 rounded-lg border border-slate-700 p-3">
          <h4 className="font-medium text-slate-100">{batch.label}</h4>
          <p className="text-sm text-slate-300">{batch.plan_count} equivalencias de Plan y {batch.conventional_count} clasificaciones de Convencional.</p>
          {batch.confirmed_at
            ? <p className="text-sm text-emerald-300">Confirmado el {dateTime.format(new Date(batch.confirmed_at))}</p>
            : <>
              <label className="flex items-center gap-2 text-sm text-slate-100">
                <input name="acknowledge" type="checkbox" required disabled={confirming !== null} />
                Confirmo las decisiones administrativas de este lote.
              </label>
              <button type="submit" disabled={confirming !== null}
                className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-500 focus-visible:outline focus-visible:outline-blue-300 disabled:opacity-50">
                {confirming === batch.id ? 'Confirmando…' : 'Confirmar equivalencias'}
              </button>
            </>}
        </form>
      ))}
    </section>
  );
}
