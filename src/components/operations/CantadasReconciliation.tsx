import { useEffect, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { SellerSourceReview } from './SellerSourceReview';
import { PresentationIngestionDiagnostic } from './PresentationIngestionDiagnostic';

type Run = { row_count: number; error_count: number; run_status: string; completed_at: string | null; issues: Array<{ row: number | null; code: string }> };
const reasons: Record<string, string> = {
  historical_missing_id: 'Falta ID de Venta',
  invalid_external_id: 'ID de Venta inválido',
  ambiguous_id: 'ID de Venta repetido',
  ambiguous_subscription: 'Identificador y cliente ambiguos',
  unresolved_roster_reference: 'Vendedor o equipo sin resolver en la última sincronización',
  historical_team_evidence_required: 'Falta evidencia de equipo histórico para el período configurado',
  conflicting_identity: 'Identidad incompatible con una operación existente',
  subscription_collision: 'Conflicto de suscripción y cliente',
  invalid_sale: 'Datos de origen inválidos',
};

export function CantadasReconciliation({ active }: { active: boolean }) {
  const { user, session } = useAuth();
  const token = session?.access_token;
  const canView = user?.role === 'admin' || user?.role === 'direccion';
  const [run, setRun] = useState<Run | null>();
  const [error, setError] = useState('');
  const [reviewOpen, setReviewOpen] = useState(false);
  useEffect(() => {
    if (!active || !token || !canView) return;
    const controller = new AbortController();
    setError('');
    fetch('/api/cantadas?view=issues', { signal: controller.signal, headers: { Authorization: 'Bearer ' + token } })
      .then(async response => {
        if (!response.ok) throw Error('No se pudo consultar la conciliación.');
        const result = await response.json();
        if (!controller.signal.aborted) setRun(result.latest);
      }).catch(() => { if (!controller.signal.aborted) setError('No se pudo consultar la conciliación.'); });
    return () => controller.abort();
  }, [active, canView, token]);
  if (!canView || !active) return null;
  return <section className="space-y-4 text-sm">
    <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
      <h2 className="font-semibold text-white">Conciliación de OP Cantadas</h2>
      {error && <p role="alert" className="mt-2 text-amber-300">{error}</p>}
      {!error && run === undefined && <p className="mt-2 text-slate-400">Consultando última sincronización…</p>}
      {!error && run === null && <p className="mt-2 text-slate-400">Todavía no hay una sincronización completa de ID Ventas.</p>}
      {run && <div className="mt-2 space-y-2 text-slate-300">
        <p>{run.row_count} filas revisadas · {run.error_count} incidencias</p>
        <p>Confirmar un Legajo habilita su uso en la conciliación. Usá Actualizar en OP Cantadas para volver a evaluar las incidencias con las equivalencias vigentes.</p>
        {run.issues.length > 0 && <ul className="max-h-72 space-y-1 overflow-auto rounded-lg bg-slate-950 p-3">
          {run.issues.map(({ row, code }, i) => <li key={`${row}-${code}-${i}`}>
            {row ? `Fila ${row} · ` : ''}{reasons[code] ?? code}
          </li>)}
        </ul>}
      </div>}
    </div>
    <PresentationIngestionDiagnostic />
    {user?.role === 'admin' && <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
      <button type="button" aria-expanded={reviewOpen} onClick={() => setReviewOpen(value => !value)}
        className="rounded-md bg-slate-800 px-3 py-2 text-xs font-semibold text-slate-200">Revisar equivalencias</button>
      {reviewOpen && <SellerSourceReview />}
    </div>}
  </section>;
}
