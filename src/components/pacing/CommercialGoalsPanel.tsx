import { TotalGoalControls } from './TotalGoalControls';
import { GoalOverview } from './GoalOverview';
import type { Report } from './PacingDashboard';
import { useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { useOperationalCalendar } from '../../context/OperationalCalendarContext';
import { periodState } from '../../utils/operationalCalendar';
import {
  COMMERCIAL_GOAL_BRANDS, COMMERCIAL_GOAL_LABELS, COMMERCIAL_STAGES, commercialStageProgress,
  type CommercialGoalKind, type CommercialGoalRevision, type CommercialGoalsReport, type CommercialGoalTarget, type CommercialStage, type CommercialStageReport,
} from '../../utils/commercialGoals';

const input = 'rounded border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white';
const panel = 'rounded-xl border border-slate-800 bg-slate-900';
const button = 'rounded bg-blue-700 px-3 py-2 text-sm font-medium text-white hover:bg-blue-600 disabled:opacity-50';
const formatDate = (date: string) => date.split('-').reverse().join('/');
const formatTime = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires', dateStyle: 'short', timeStyle: 'short',
});

export function CommercialGoalsPanel({ report, onOpenCalendar, onTotalsSaved }: { report?: Report; onOpenCalendar: () => void; onTotalsSaved: () => void }) {
  const { session, user } = useAuth();
  const token = session?.access_token;
  const calendar = useOperationalCalendar();
  const periodId = calendar.selected?.id ?? '';
  const [teamId, setTeamId] = useState('');
  const [sellerId, setSellerId] = useState('');
  const [brand, setBrand] = useState<string>(COMMERCIAL_GOAL_BRANDS[0]);
  const [kind, setKind] = useState<CommercialGoalKind>('official_brand');
  const [recipient, setRecipient] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [configOpen, setConfigOpen] = useState(true);
  const [result, setResult] = useState<{ token: string; key: string; data?: CommercialGoalsReport; error?: string }>();
  const requestKey = `${periodId}/${refresh}/${calendar.version}/${calendar.today}`;

  useEffect(() => {
    if (!token || !periodId) return;
    const controller = new AbortController();
    const query = `?period=${encodeURIComponent(periodId)}`;
    fetch(`/api/commercial-goals${query}`, {
      headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, cache: 'no-store',
    }).then(async response => {
      const payload = await response.json();
      if (controller.signal.aborted) return;
      setResult(response.ok
        ? { token, key: requestKey, data: payload }
        : { token, key: requestKey, error: payload.message || 'No se pudieron cargar los objetivos.' });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ token, key: requestKey, error: 'No se pudieron cargar los objetivos.' });
    });
    return () => controller.abort();
  }, [token, periodId, requestKey]);

  const previous = result?.token === token ? result : undefined;
  const current = previous?.key === requestKey ? previous : undefined;
  const data = current?.data;
  const options = calendar.periods;
  const period = data?.periods.find(item => item.id === periodId && item.id === data.periodId);
  const goals = (data?.history ?? []).filter(row => row.brand === brand && row.kind === kind);
  const targetOptions = new Map<string, CommercialGoalTarget>();
  for (const target of data?.targets ?? []) {
    if (target.kind === kind && (period?.open || kind === 'official_brand')) targetOptions.set(target.recipient_id, target);
  }
  for (const row of goals) {
    if (!targetOptions.has(row.recipient_id)) targetOptions.set(row.recipient_id, { ...row, editable: false });
  }
  const selectorRows = [...(period?.open ? data?.targets ?? [] : []), ...(data?.history ?? []).map(row => ({ ...row, editable: false }))];
  const teams = new Map(selectorRows.filter(row => row.kind === 'ideal_team').map(row => [row.recipient_id, row.recipient_name]));
  const selectedTeam = teams.has(teamId) ? teamId : '';
  const sellers = new Map(selectorRows.filter(row => row.kind === 'assigned_seller' &&
    (!selectedTeam || row.team_id === selectedTeam)).map(row => [row.recipient_id, row.recipient_name]));
  const selectedSeller = sellers.has(sellerId) ? sellerId : '';
  const currentRecipient = targetOptions.has(recipient) ? recipient : '';
  const targets = [...targetOptions.values()].filter(item => (!currentRecipient || item.recipient_id === currentRecipient)
    && (!selectedTeam || item.kind === 'official_brand' || item.team_id === selectedTeam)
    && (!selectedSeller || item.kind === 'official_brand' || item.kind === 'ideal_team' || item.recipient_id === selectedSeller));

  return (
    <section className="space-y-4" aria-labelledby="commercial-goals">
      {calendar.error && <p role="alert" className="text-red-300">{calendar.error}</p>}
      {!calendar.loading && !calendar.error && !calendar.selected && <div className={panel + ' space-y-2 p-4'}>
        <p role="status">No hay un período comercial vigente. Elegí un período para consultar sus objetivos.</p>
        {['admin','direccion'].includes(user?.role ?? '') && <button type="button" className={button} onClick={onOpenCalendar}>Configurar fechas del período</button>}
      </div>}
      {report && <TotalGoalControls key={periodId} report={report} onSaved={onTotalsSaved} />}
      {data && period?.open && token && targets.some(target => target.editable) &&
        <details className={panel + ' p-4'} open={configOpen} onToggle={event => setConfigOpen(event.currentTarget.open)}>
          <summary className="cursor-pointer font-semibold">Configurar objetivos</summary>
          <div className="mt-3 divide-y divide-slate-800">
            {targets.filter(target => target.editable).map(target => {
              const latest = goals.find(row => row.recipient_id === target.recipient_id);
              return <GoalForm key={[period.id, brand, kind, target.recipient_id, latest?.id].join('/')}
                target={target} latest={latest} token={token} periodId={period.id} brand={brand}
                onSaved={() => { setRefresh(value => value + 1); }}
                onRefresh={() => setRefresh(value => value + 1)} />;
            })}
          </div>
        </details>}
      {report && user && <GoalOverview report={report} role={user.role} exclusions={calendar.selected?.exclusions}
        totalGoals={report.totalGoals} goals={period?.id === report.period.id ? data : undefined} />}
      <div className={`${panel} space-y-4 p-4 sm:p-5`}>
        <h2 id="commercial-goals" className="text-lg font-semibold">Objetivos comerciales</h2>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <label className="grid gap-1 text-sm text-slate-300">Período
            <select className={input} value={calendar.periodId} onChange={event => {
              const chosen = options.find(item => item.id === event.target.value);
              if (chosen) calendar.selectOfficial(chosen);
              else calendar.returnToCurrent();
            }}>
              <option value="">Período vigente</option>
              {options.map(item => <option key={item.id} value={item.id}>
                {formatDate(item.start)} al {formatDate(item.end)}
                {periodState(item, calendar.today) === 'closed' ? ' · Cerrado' : periodState(item, calendar.today) === 'future' ? ' · Futuro' : ''}
              </option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm text-slate-300">Marca
            <select className={input} value={brand} onChange={event => setBrand(event.target.value)}>
              {COMMERCIAL_GOAL_BRANDS.map(item => <option key={item}>{item}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm text-slate-300">Tipo de objetivo
            <select className={input} value={kind} onChange={event => {
              setKind(event.target.value as CommercialGoalKind);
              setRecipient('');
            }}>
              {Object.entries(COMMERCIAL_GOAL_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {teams.size > 0 && <label className="grid gap-1 text-sm text-slate-300">Equipo
            <select className={input} value={selectedTeam} onChange={event => {
              setTeamId(event.target.value); setSellerId(''); setRecipient('');
            }}>
              <option value="">Todos los visibles</option>
              {[...teams].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>}
          {sellers.size > 0 && <label className="grid gap-1 text-sm text-slate-300">Vendedor
            <select className={input} value={selectedSeller} onChange={event => {
              setSellerId(event.target.value); setRecipient('');
            }}>
              <option value="">Todos los visibles</option>
              {[...sellers].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>}
          {targetOptions.size > 1 && <label className="grid gap-1 text-sm text-slate-300">Destinatario
            <select className={input} value={currentRecipient} onChange={event => setRecipient(event.target.value)}>
              <option value="">Todos los visibles</option>
              {[...targetOptions.values()].map(item => <option key={item.recipient_id} value={item.recipient_id}>{item.recipient_name}</option>)}
            </select>
          </label>}
        </div>
      </div>
      {(calendar.loading || (periodId && !current)) && <p role="status">Cargando objetivos…</p>}
      {current?.error && <p role="alert" className="text-red-300">{current.error}</p>}
      {data && !period && <p role="status" className="text-slate-300">
        {options.length ? 'Elegí un período configurado para consultar sus objetivos.' : 'Todavía no hay períodos comerciales configurados.'}
      </p>}
      {data && period && <>
        <p className="text-sm text-slate-300">
          {formatDate(period.start)} al {formatDate(period.end)} · {period.open ? 'Abierto' : 'Sólo lectura'}
        </p>
        {targets.length === 0 && <p role="status">Sin objetivos visibles para esta selección.</p>}
        <div className="space-y-3">
          {targets.map(target => {
            const history = goals.filter(row => row.recipient_id === target.recipient_id);
            return <GoalRow key={`${period.id}/${brand}/${kind}/${target.recipient_id}/${history[0]?.id ?? ''}`}
              target={target} history={history} brand={brand}
              stages={data.stages} teamId={selectedTeam} sellerId={selectedSeller} />;
          })}
        </div>
      </>}
    </section>
  );
}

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

function GoalRow({ target, history, brand, stages, teamId, sellerId }: {
  target: CommercialGoalTarget; history: CommercialGoalRevision[]; brand: string;
  stages?: CommercialStageReport; teamId: string; sellerId: string;
}) {
  const latest = history[0];
  return (
    <article className={panel + ' space-y-3 p-4'}>
      <h3 className="font-semibold">{target.kind === 'official_brand' ? brand : target.recipient_name}</h3>
      <p className="text-sm text-slate-300">{latest ? latest.value + ' ventas' : 'Sin objetivo configurado'}</p>
      {target.kind !== 'suggested_seller' && <dl className="grid gap-2 sm:grid-cols-3">
        {(Object.entries(COMMERCIAL_STAGES) as [CommercialStage, string][]).map(([stage, label]) => {
          const advance = commercialStageProgress(stage, stages, latest, target, brand, teamId, sellerId);
          return <div key={stage} className="rounded bg-slate-950 p-3">
            <dt className="text-sm font-medium">{label}</dt>
            <dd className="text-sm text-slate-300">
              {advance.count === null ? 'Sin dato' : advance.count}
              {advance.percent !== null && ` · ${new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 }).format(advance.percent)} %`}
              <span className="block text-xs text-slate-400">{advance.status}</span>
            </dd>
          </div>;
        })}
      </dl>}
      {history.length > 0 && <details>
        <summary className="cursor-pointer text-sm text-blue-300">Historial ({history.length})</summary>
        <ul className="mt-2 divide-y divide-slate-800 text-sm text-slate-300">
          {history.map(row => <li key={row.id} className="py-2">
            {formatTime.format(new Date(row.changed_at))} · {row.actor_name ?? 'Autor histórico'} · {row.previous_value ?? 'Sin objetivo'} → {row.value}
          </li>)}
        </ul>
      </details>}
    </article>
  );
}
