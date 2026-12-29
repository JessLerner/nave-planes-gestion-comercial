import { useEffect, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { foxExtractionDate, foxCutRequest, selectFoxMonth } from '../../utils/foxCommercialCut';
import { argentinaDate } from '../../utils/commercialPeriod';
import { formatOperationalDate } from '../../utils/operationalCalendar';

const number = new Intl.NumberFormat('es-AR');

export function FoxCommercialCutPanel({ teamIds, sellerId, managerId, month, currentMonth, onOpenFox, allCrm, alertsOnly }:  {
  month: string; currentMonth: string; managerId: string;
  allCrm?: boolean; alertsOnly?: boolean;
  teamIds: readonly string[]; sellerId: string; onOpenFox: () => void;
}) {
  const { session } = useAuth();
  const token = session?.access_token;
  const scope = { teamIds, sellerId, managerId, allCrm: allCrm && month === currentMonth };
  const url = foxCutRequest(scope, month, currentMonth);
  const [result, setResult] = useState<{ token: string; url: string; payload?: unknown; error?: boolean }>();

  useEffect(() => {
    if (!token || !url) return;
    const controller = new AbortController();
    fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Fox no disponible');
        const payload: unknown = await response.json();
        if (!controller.signal.aborted) setResult({ token, url, payload });
      }).catch(() => {
        if (!controller.signal.aborted) setResult({ token, url, error: true });
      });
    return () => controller.abort();
  }, [token, url]);

  const current = token && url && result?.token === token && result.url === url ? result : undefined;
  const cut = selectFoxMonth(current?.payload, scope, month, currentMonth);
  const extracted = foxExtractionDate(current?.payload, argentinaDate());
  const rows = cut ? [
    ['Leads', cut.counts.total_leads], ['Sin gestión', cut.counts.sin_gestion], ['Con gestión', cut.counts.con_gestion],
    ['Abiertos', cut.counts.abiertos], ['Cerrados', cut.counts.cerrados], ['Leads marcados vendidos', cut.counts.vendidos],
  ] as const : [];

  return <section aria-labelledby="fox-commercial-cut" className="space-y-3 rounded-xl border border-slate-800 bg-slate-900 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 id="fox-commercial-cut" className="font-semibold">Fox CRM · {month} · {month < currentMonth ? 'Historial oficial' : 'Corte mensual'}</h3>
        {cut && <p className="text-sm text-slate-400">{month === currentMonth
          ? (extracted ? 'Extracción del ' + formatOperationalDate(extracted) + ' (ART)' : 'Fecha de extracción sin acreditar')
            + ' · Fecha nominal ' + formatOperationalDate(cut.date)
          : 'Cierre del ' + formatOperationalDate(cut.date)} · Equipos vinculados en tu alcance</p>}
      </div>
      {month === currentMonth && <button type="button" className="text-sm text-blue-300 hover:underline" onClick={onOpenFox}>{alertsOnly ? "Ir al módulo CRM" : "Abrir Fox CRM"}</button>}
    </div>
    {cut ? <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      {rows.filter(([label]) => !alertsOnly || label === 'Sin gestión').map(([label, count]) => <div key={label}>
        <dt className="text-xs text-slate-400">{label}</dt>
        <dd className="text-sm font-semibold tabular-nums">{number.format(count)}</dd>
      </div>)}
    </dl> : <p role="status" className="text-sm text-slate-300">
      {current?.error ? 'No se pudo consultar el último corte.' : token && url && !current
        ? 'Consultando el último corte…' : 'Sin corte disponible para este mes y selección.'}
    </p>}
  </section>;
}
