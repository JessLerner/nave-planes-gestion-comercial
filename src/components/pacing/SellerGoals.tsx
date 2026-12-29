import { useEffect, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { COMMERCIAL_GOAL_BRANDS, type CommercialGoalsReport } from '../../utils/commercialGoals';
import { GoalForm } from './CommercialGoalsPanel';

export function SellerGoals({ periodId, sellerId, teamId, sales, coverageCertified }: {
  periodId: string; sellerId: string; teamId: string;
  sales: readonly { brand: string; count: number }[]; coverageCertified: boolean;
}) {
  const token = useAuth().session?.access_token;
  const [brand, setBrand] = useState<string>(COMMERCIAL_GOAL_BRANDS[0]);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; token: string; data?: CommercialGoalsReport }>();
  const key = periodId + '/' + revision;
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    fetch('/api/commercial-goals?period=' + encodeURIComponent(periodId), {
      headers: { Authorization: 'Bearer ' + token }, signal: controller.signal, cache: 'no-store',
    }).then(async response => {
      const data = response.ok ? await response.json() as CommercialGoalsReport : undefined;
      if (!controller.signal.aborted) setResult({ key, token, data });
    }).catch(() => { if (!controller.signal.aborted) setResult({ key, token }); });
    return () => controller.abort();
  }, [key, periodId, token]);
  if (!token || result?.key !== key || result.token !== token) return <p role="status">Cargando metas…</p>;
  if (!result.data || result.data.periodId !== periodId) return <p role="status">Metas no disponibles.</p>;
  const { history, targets, periods } = result.data;
  const open = periods.some(period => period.id === periodId && period.open);
  const refresh = () => setRevision(value => value + 1);
  const observed = sales.filter(row => row.brand.toLocaleLowerCase('es') === brand.toLocaleLowerCase('es'))
    .reduce((sum, row) => sum + row.count, 0);
  const units = observed || (coverageCertified ? 0 : null);
  return <div className="grid gap-2 text-left">
    <label>Marca <select value={brand} onChange={event => setBrand(event.target.value)}
      className="rounded border border-slate-700 bg-slate-950 p-1">
      {COMMERCIAL_GOAL_BRANDS.map(item => <option key={item}>{item}</option>)}
    </select></label>
    {(['assigned_seller', 'suggested_seller'] as const).map(kind => {
      const target = targets.find(row => row.kind === kind && row.recipient_id === sellerId && row.team_id === teamId);
      const latest = history.find(row => row.kind === kind && row.brand === brand && row.recipient_id === sellerId && row.team_id === teamId);
      if (!target && !latest) return null;
      return <div key={kind}>
        <p>{kind === 'assigned_seller' ? 'Meta asignada por marca' : 'Propuesta por marca'} · {latest?.value ?? 'Sin meta'}</p>
        {kind === 'assigned_seller' && latest && <p>
          Cumplimiento · {latest.value > 0 && units != null ? Math.round(units / latest.value * 100) + '%' : '—'}
        </p>}
        {target?.editable && open && <GoalForm key={[brand, kind, latest?.id].join('/')} target={target}
          latest={latest} token={token} periodId={periodId} brand={brand} onRefresh={refresh} onSaved={refresh} />}
      </div>;
    })}
  </div>;
}
