import { useState } from 'react';
import { getSupabaseClient } from '../../auth/supabase';

export function PresentationIngestionDiagnostic() {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');

  async function checkIngestion() {
    setPending(true);
    setMessage('Verificando…');
    try {
      const client = await getSupabaseClient();
      const session = (await client?.auth.getSession())?.data.session;
      if (!session) {
        setMessage('Volvé a iniciar sesión para verificar.');
        return;
      }
      const response = await fetch('/api/presentation-ingestion-diagnostic', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + session.access_token },
      });
      const result = await response.json();
      setMessage(response.status === 503 && result.error === 'ingestion_disabled'
        ? 'HTTP 503 · ingestion_disabled'
        : `No se comprobó la guarda (HTTP ${result.gatewayStatus ?? response.status}). Avisá a coordinación.`);
    } catch {
      setMessage('No se pudo completar la verificación. Avisá a coordinación.');
    } finally {
      setPending(false);
    }
  }

  return <div className="space-y-2">
    <button type="button" onClick={checkIngestion} disabled={pending}
      className="rounded border border-slate-600 px-3 py-2 text-sm text-white disabled:opacity-60">
      Verificar que la ingesta esté apagada
    </button>
    <p className="text-sm text-slate-300" role="status">{message}</p>
  </div>;
}
