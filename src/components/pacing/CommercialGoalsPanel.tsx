import { Fragment, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Building2, ChevronDown, ChevronRight, Pencil, Save, Tags, Users } from 'lucide-react';
import { useAuth } from '../../auth/AuthProvider';
import { useOperationalCalendar } from '../../context/OperationalCalendarContext';
import { periodState, type OperationalPeriod } from '../../utils/operationalCalendar';
import { COMMERCIAL_GOAL_LABELS } from '../../utils/commercialGoals';
import type { Report } from './PacingDashboard';
import {
  displayedGoal, goalConfiguration, goalDifference, parseGoal, sumGoals,
  type Draft, type GoalConfiguration, type GoalField, type GoalTotal,
} from './goalConfiguration';

const sections = [
  { id: 'company', label: 'Empresa', description: 'Meta general y suma de los equipos', icon: Building2 },
  { id: 'teams', label: 'Equipos', description: 'Metas por equipo y vendedor', icon: Users },
  { id: 'brands', label: 'Marcas', description: 'Objetivos por marca comercial', icon: Tags },
] as const;
type Section = typeof sections[number]['id'];
const panel = 'rounded-2xl border border-blue-900/70 bg-[#0d172a]';
const button = 'rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-300 disabled:opacity-50';
const cell = 'px-4 py-2.5 text-right tabular-nums';
const tableHeading = 'bg-[#101e36] text-sm font-semibold text-slate-200';
const foot = 'border-t border-blue-500/40 bg-[#173466] font-bold text-white';
const tableFrame = 'rounded-xl border border-[#254267] bg-[#0d182c]';
const formatNumber = new Intl.NumberFormat('es-AR');
const formatTime = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires', dateStyle: 'short', timeStyle: 'short',
});
const date = (value: string) => value.split('-').reverse().join('/');
const show = (value: number | null) => value === null ? '—' : formatNumber.format(value);
const comparable = (total: GoalTotal) => total.complete ? total.amount : null;

function TotalValue({ total }: { total: GoalTotal }) {
  return <span className="inline-flex flex-col items-end gap-0.5">
    <span aria-label={total.amount === null ? 'Sin metas configuradas' : undefined}
      className={total.amount === null ? 'text-slate-400' : 'text-lg font-bold leading-tight'}>{show(total.amount)}</span>
    {total.amount !== null && !total.complete && <small className="whitespace-nowrap text-xs font-medium text-slate-300">Suma parcial</small>}
  </span>;
}

function Difference({ amount }: { amount: number | null }) {
  const tone = amount === null ? 'text-slate-400' : amount < 0 ? 'text-red-300' : amount > 0 ? 'text-emerald-300' : 'text-slate-300';
  return <span aria-label={amount === null ? 'Diferencia no disponible' : undefined}
    className={'text-lg font-bold tabular-nums ' + tone}>{amount !== null && amount > 0 ? '+' : ''}{show(amount)}</span>;
}

type Loaded = { period: OperationalPeriod; data: GoalConfiguration };
type DraftSession = Loaded & { values: Draft };

export function CommercialGoalsPanel({ enabled, historicalRoster, onOpenCalendar, onSaved }: {
  enabled: boolean; historicalRoster?: Report; onOpenCalendar: () => void; onSaved: () => void;
}) {
  const { session, user } = useAuth();
  const token = session?.access_token;
  const calendar = useOperationalCalendar();
  const { selected, today, version, registerSelectionGuard } = calendar;
  const selectedId = selected?.id;
  const role = user?.role ?? '';
  const direction = role === 'admin' || role === 'direccion';
  const [section, setSection] = useState<Section>(() => direction ? 'company' : 'teams');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [result, setResult] = useState<{ key: string; token: string; data?: GoalConfiguration; error?: string }>();
  const [revision, setRevision] = useState(0);
  const [draft, setDraft] = useState<DraftSession>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ period: string; text: string; error?: boolean }>();
  const [conflict, setConflict] = useState(false);
  const requestKey = [selectedId, version, today, revision].join('/');
  const dirty = Boolean(draft);
  const current = result?.key === requestKey && result.token === token ? result : undefined;
  const loaded = selected && current?.data ? { period: selected, data: current.data } : undefined;
  const editing = draft ?? loaded;
  const matchesCalendar = Boolean(editing && selectedId === editing.period.id);
  const databaseOpen = editing?.data.periods.find(period => period.id === editing.period.id)?.open === true;
  const editable = Boolean(editing && matchesCalendar && selected && periodState(selected, today) === 'open' && databaseOpen);
  const configuration = useMemo(
    () => editing?.data ? goalConfiguration(editing.data, databaseOpen, role, historicalRoster) : undefined,
    [editing?.data, databaseOpen, role, historicalRoster],
  );

  useEffect(() => {
    if (!enabled || !token || !selectedId) return;
    const controller = new AbortController();
    fetch('/api/commercial-goals?view=configuration&period=' + encodeURIComponent(selectedId), {
      headers: { Authorization: 'Bearer ' + token }, signal: controller.signal, cache: 'no-store',
    }).then(async response => {
      const payload = await response.json();
      if (controller.signal.aborted) return;
      if (response.ok && payload.periodId === selectedId) setResult({ key: requestKey, token, data: payload });
      else setResult({ key: requestKey, token, error: payload.message || 'No se pudieron cargar los objetivos.' });
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ key: requestKey, token, error: 'No se pudieron cargar los objetivos.' });
    });
    return () => controller.abort();
  }, [enabled, token, selectedId, requestKey]);

  useEffect(() => {
    if (!dirty && !busy) return;
    const exit = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', exit);
    const unregister = registerSelectionGuard(() => {
      if (busy) return false;
      if (!window.confirm('Hay objetivos sin guardar. ¿Querés salir y descartar esos cambios?')) return false;
      setDraft(undefined);
      setConflict(false);
      setNotice(undefined);
      return true;
    });
    return () => { unregister(); window.removeEventListener('beforeunload', exit); };
  }, [dirty, busy, registerSelectionGuard]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !configuration || !token || !editable || conflict || busy) return;
    const changes = [];
    for (const field of configuration.fields) {
      const text = draft.values[field.key];
      if (text === undefined || !field.change) continue;
      const value = parseGoal(text);
      if (value === null) {
        setNotice({ period: draft.period.id, error: true, text: field.label + ': ingresá un número entero no negativo.' });
        return;
      }
      changes.push({ ...field.change, value });
    }
    if (!changes.length) return;
    const period = draft.period.id;
    setBusy(true);
    setNotice(undefined);
    try {
      const response = await fetch('/api/commercial-goals', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ view: 'batch', periodId: period, changes }),
      });
      const payload = await response.json();
      if (!response.ok) {
        if (response.status === 409) setConflict(true);
        throw new Error(payload.message || 'No se pudieron guardar los objetivos.');
      }
      setDraft(undefined);
      setRevision(value => value + 1);
      setNotice({ period, text: 'Objetivos guardados correctamente.' });
      onSaved();
    } catch (error) {
      setNotice({ period, error: true, text: error instanceof Error ? error.message : 'No se pudieron guardar los objetivos.' });
    } finally {
      setBusy(false);
    }
  }

  function changeValue(field: GoalField, text: string) {
    if (!editing || !editable || !field.change || busy) return;
    setNotice(undefined);
    setDraft(previous => {
      const values = { ...previous?.values };
      const original = field.saved?.value;
      if ((!field.saved && text === '') || (parseGoal(text) === original && field.change?.kind !== 'approval')) delete values[field.key];
      else values[field.key] = text;
      return Object.keys(values).length ? { ...editing, values } : undefined;
    });
  }

  function discardAndReload() {
    if (dirty && !window.confirm('¿Descartar los objetivos sin guardar y actualizar los datos?')) return;
    setDraft(undefined);
    setConflict(false);
    setNotice(undefined);
    setRevision(value => value + 1);
  }

  const values = draft?.values ?? {};
  const value = (field: GoalField) => displayedGoal(field, values);
  const renderGoal = (field: GoalField) => {
    const draftValue = values[field.key];
    return editable && field.change
      ? <span className="relative inline-flex w-28 sm:w-32">
        <Pencil size={13} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sky-300" />
        <input type="text" inputMode="numeric" autoComplete="off" aria-label={field.label}
          value={draftValue ?? field.saved?.value ?? ''} placeholder={field.placeholder ?? '—'}
          aria-invalid={draftValue !== undefined && parseGoal(draftValue) === null}
          onChange={event => changeValue(field, event.target.value)} disabled={busy || conflict}
          className="w-full rounded-lg border border-sky-500/60 bg-[#102749] py-1.5 pr-3 pl-8 text-right text-base font-semibold text-sky-50 tabular-nums placeholder:text-slate-400 hover:border-sky-400 focus:border-cyan-300 focus:ring-2 focus:ring-cyan-400/30 focus:outline-none aria-invalid:border-rose-400" />
      </span>
      : <span className="text-base font-semibold tabular-nums">{show(value(field))}</span>;
  };

  const totals = configuration?.teams.map(team => ({
    team, proposed: value(team.proposed), assigned: sumGoals(team.sellers.map(value)),
  })) ?? [];
  const namedTeams = totals.filter(row => row.team.id);
  const sumProposed = sumGoals(namedTeams.map(row => row.proposed));
  const sumAssigned = sumGoals(namedTeams.map(row => row.assigned));
  const shownPeriod = editing?.period ?? selected;
  const shownNotice = notice && notice.period === shownPeriod?.id ? notice : undefined;

  return <section aria-labelledby="commercial-goals" className={panel}>
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-blue-900/60 p-4 sm:px-6">
      <div>
        <h2 id="commercial-goals" className="text-2xl font-bold tracking-tight text-white">Objetivos comerciales</h2>
        {shownPeriod && <p className="mt-1 text-sm font-medium text-slate-400">{date(shownPeriod.start)} al {date(shownPeriod.end)}
          {!editable && editing && ' · Solo lectura'}</p>}
      </div>
      {configuration && editable && configuration.fields.some(field => field.change) &&
        <button type="submit" form="commercial-goals-form" disabled={!dirty || busy || conflict} className={button + ' inline-flex items-center gap-2'}>
          <Save size={16} aria-hidden="true" /> {busy ? 'Guardando…' : 'Guardar objetivos'}
        </button>}
    </header>
    <div className="space-y-4 p-4 sm:px-6">
      {calendar.error && <p role="alert" className="text-rose-300">{calendar.error}</p>}
      {calendar.loading && !draft && <p role="status">Cargando calendario…</p>}
      {!calendar.loading && !calendar.error && !selected && !draft && <div className="flex flex-wrap items-center gap-3">
        <p role="status">{calendar.activePeriod ? 'No hay un período seleccionado.' : 'No hay un período comercial vigente.'}
          {' '}Elegí un período en el Calendario operativo.</p>
        <button type="button" className={button} onClick={onOpenCalendar}>Abrir Calendario operativo</button>
      </div>}
      {shownNotice && <p role={shownNotice.error ? 'alert' : 'status'} className={shownNotice.error ? 'text-rose-300' : 'text-emerald-300'}>{shownNotice.text}</p>}
      {current?.error && <p role="alert" className="text-rose-300">{current.error}
        {' '}<button type="button" className="underline" onClick={discardAndReload}>Reintentar</button>
      </p>}
      {selected && !current && !draft && <p role="status">Cargando objetivos…</p>}
      {draft && (!matchesCalendar || !editable) && <p role="alert" className="text-amber-200">El período del borrador cambió o cerró. Ya no se pueden guardar esos cambios.</p>}
      {(conflict || (draft && !editable)) && <button type="button" className="text-sm text-blue-300 underline" onClick={discardAndReload}>Descartar borrador y actualizar</button>}
      {configuration && editing && <>
        <nav className="grid grid-cols-1 gap-3 md:grid-cols-3" aria-label="Configuración de objetivos">
          {sections.map(({ id, label, description, icon: Icon }) => <button type="button" key={id} aria-pressed={section === id}
            onClick={() => setSection(id)} className={'flex min-h-20 items-center gap-3 rounded-xl border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300 lg:px-4 ' +
              (section === id ? 'border-cyan-300 bg-linear-to-br from-[#154a9b] to-[#17366a] shadow-[inset_0_0_0_1px_#67e8f933]' : 'border-[#294467] bg-[#14233c] hover:border-sky-500 hover:bg-[#172d4c]')}>
            <span className={'grid size-10 shrink-0 place-items-center rounded-lg border lg:size-11 ' +
              (section === id ? 'border-cyan-300/50 bg-sky-300/15 text-cyan-100' : 'border-blue-700/50 bg-blue-800/30 text-sky-300')}>
              <Icon size={22} aria-hidden="true" />
            </span>
            <span className="min-w-0">
              <span className="block text-base font-bold text-white lg:text-lg">{label}</span>
              <span className={'mt-0.5 block text-xs leading-snug lg:text-sm ' + (section === id ? 'text-sky-100' : 'text-slate-300')}>{description}</span>
            </span>
          </button>)}
        </nav>
        <form id="commercial-goals-form" onSubmit={save}>
          {section === 'company' && <div className={tableFrame + ' overflow-hidden'}>
            <h3 className="border-b border-blue-900/60 bg-[#101e36] px-4 py-3 text-lg font-bold text-white">Objetivos de empresa</h3>
            <dl className="divide-y divide-blue-900/50">
              {(direction || configuration.company.saved) && <div className="flex items-center justify-between gap-3 px-4 py-3">
                <dt className="font-semibold">{configuration.company.label}</dt><dd>{renderGoal(configuration.company)}</dd>
              </div>}
              <div className={foot + ' flex items-center justify-between gap-3 px-4 py-3'}>
                <dt>{direction ? 'Suma de metas de equipos' : 'Suma de metas de equipos a tu alcance'}</dt><dd><TotalValue total={sumAssigned} /></dd>
              </div>
              {(direction || configuration.company.saved) && <div className="flex items-center justify-between gap-3 px-4 py-3">
                <dt className="font-semibold">Diferencia</dt><dd><Difference amount={goalDifference(comparable(sumAssigned), value(configuration.company))} /></dd>
              </div>}
            </dl>
          </div>}
          {section === 'teams' && (totals.length ? <div className={tableFrame + ' overflow-x-auto'}>
            <table className="w-full min-w-[540px] text-sm" aria-label="Objetivos por equipo">
              <caption className="border-b border-blue-900/60 bg-[#101e36] px-4 py-3 text-left text-lg font-bold text-white">Objetivos por equipo</caption>
              <thead className={tableHeading}><tr>
                <th scope="col" className="px-4 py-3 text-left">Equipo / Supervisor</th><th scope="col" className={cell}>Meta propuesta</th>
                <th scope="col" className={cell}>Meta del supervisor</th><th scope="col" className={cell}>Diferencia</th>
              </tr></thead>
              <tbody>{totals.map(({ team, proposed, assigned }) => {
                const key = editing.period.id + ':' + team.id;
                const detailId = 'commercial-team-' + (team.id || 'unassigned');
                return <Fragment key={key}>
                  <tr className={'border-t border-blue-900/60 ' + (expanded[key] ? 'bg-blue-950/35' : 'hover:bg-blue-950/25')}>
                    <th scope="row" className="px-4 py-2.5 text-left font-medium">
                      <button className="inline-flex items-center gap-2 rounded text-left hover:text-sky-200" type="button"
                        aria-expanded={Boolean(expanded[key])} aria-controls={expanded[key] ? detailId : undefined}
                        onClick={() => setExpanded(previous => ({ ...previous, [key]: !previous[key] }))}>
                        <span className="grid size-7 shrink-0 place-items-center rounded-md border border-blue-800/70 bg-blue-950/50 text-sky-300">
                          {expanded[key] ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
                        </span>
                        <span className="font-semibold">{team.name}{team.supervisor && team.supervisor !== team.name && <small className="block text-xs font-medium text-slate-400">{team.supervisor}</small>}</span>
                      </button>
                    </th>
                    <td className={cell}>{renderGoal(team.proposed)}</td><td className={cell}><TotalValue total={assigned} /></td>
                    <td className={cell}><Difference amount={goalDifference(comparable(assigned), proposed)} /></td>
                  </tr>
                  {expanded[key] && <tr id={detailId}><td colSpan={4} className="bg-slate-950/60 px-4 py-3 sm:px-8">
                    {team.sellers.length ? <table className="w-full" aria-label={'Vendedores de ' + team.name}>
                      <thead className={tableHeading}><tr><th scope="col" className="px-4 py-2 text-left">Vendedor</th>
                        <th scope="col" className={cell}>Objetivo individual</th></tr></thead>
                      <tbody className="divide-y divide-slate-800">{team.sellers.map(seller => <tr key={seller.key}>
                        <th scope="row" className="px-4 py-2 text-left font-normal">{seller.label}</th><td className={cell}>{renderGoal(seller)}</td>
                      </tr>)}</tbody>
                      <tfoot className={foot}><tr><th scope="row" className="px-4 py-2 text-left">Total equipo</th><td className={cell}><TotalValue total={assigned} /></td></tr></tfoot>
                    </table> : <p className="px-4 py-2 text-slate-400">Sin vendedores registrados para este equipo y período.</p>}
                    {(team.manager.change || team.manager.saved || team.priorProposal || team.approval.saved) && <dl className="mt-3 space-y-2 border-t border-blue-900/50 px-4 py-3">
                      {(team.manager.change || team.manager.saved) && <div className="flex items-center justify-between gap-3"><dt>{team.manager.label}</dt><dd>{renderGoal(team.manager)}</dd></div>}
                      {team.priorProposal && <div className="flex items-center justify-between gap-3"><dt>Propuesta previa de Supervisión</dt><dd>{show(team.priorProposal.value)}</dd></div>}
                      {(team.approval.change || team.approval.saved) && <div className="flex items-center justify-between gap-3"><dt>{team.approval.label}</dt><dd>{renderGoal(team.approval)}</dd></div>}
                    </dl>}
                  </td></tr>}
                </Fragment>;
              })}</tbody>
              <tfoot className={foot}><tr><th scope="row" className="px-4 py-3 text-left">Total</th><td className={cell}><TotalValue total={sumProposed} /></td>
                <td className={cell}><TotalValue total={sumAssigned} /></td><td className={cell}><Difference amount={goalDifference(comparable(sumAssigned), comparable(sumProposed))} /></td></tr></tfoot>
            </table>
          </div> : <p className="text-sm text-slate-400">Sin equipos registrados para este alcance y período.</p>)}
          {section === 'brands' && <div className={tableFrame + ' overflow-hidden'}>
            <table className="w-full text-sm" aria-label="Objetivos por marca">
              <caption className="border-b border-blue-900/60 bg-[#101e36] px-4 py-3 text-left text-lg font-bold text-white">Objetivos por marca</caption>
              <thead className={tableHeading}><tr><th scope="col" className="px-4 py-3 text-left">Marca</th><th scope="col" className={cell}>Objetivo</th></tr></thead>
              <tbody className="divide-y divide-blue-900/45">{configuration.brands.map(brand =>
                <tr key={brand.key}><th scope="row" className="px-4 py-2.5 text-left font-medium">{brand.label}</th><td className={cell}>{renderGoal(brand)}</td></tr>
              )}</tbody>
              <tfoot className={foot}><tr><th scope="row" className="px-4 py-3 text-left">Total</th>
                <td className={cell}><TotalValue total={sumGoals(configuration.brands.map(value))} /></td></tr></tfoot>
            </table>
          </div>}
        </form>
        <GoalHistory key={editing.period.id + '/' + section} data={editing.data} section={section} />
      </>}
    </div>
  </section>;
}

const totalLabels = { direction: 'Meta propuesta', manager: 'Meta de Gerencia', proposal: 'Propuesta previa de Supervisión', approval: 'Aprobación de propuesta' };

function GoalHistory({ data, section }: { data: GoalConfiguration; section: Section }) {
  const [open, setOpen] = useState(false);
  const totalRows = section === 'brands' ? [] : data.totalHistory.filter(row => (row.team_id === null) === (section === 'company'));
  const otherRows = section === 'company' ? [] : data.history.filter(row => (row.kind === 'official_brand') === (section === 'brands'));
  if (!totalRows.length && !otherRows.length) return null;
  return <details className="rounded-lg border border-blue-900/60 px-4 py-2.5 text-sm" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-medium text-blue-300">Historial de cambios</summary>
    {open && <ul className="mt-2 max-h-72 divide-y divide-slate-800 overflow-auto">
      {[
        ...totalRows.map(row => ({ key: 'total-' + row.id, time: row.changed_at, author: row.actor_name, text:
          [row.team_id ? data.teamLabels.find(team => team.id === row.team_id)?.name : null,
            totalLabels[row.kind], show(row.value)].filter(Boolean).join(' · ') })),
        ...otherRows.map(row => ({ key: 'goal-' + row.id, time: row.changed_at, author: row.actor_name, text:
          [row.kind === 'official_brand' ? row.brand : row.recipient_name,
            String(row.brand) === '__seller_total__' ? 'Objetivo individual' :
              row.kind === 'official_brand' ? 'Objetivo por marca' : COMMERCIAL_GOAL_LABELS[row.kind] + ' · ' + row.brand,
            show(row.previous_value) + ' → ' + show(row.value)].join(' · ') })),
      ].sort((a, b) => b.time.localeCompare(a.time)).map(row => <li className="py-2" key={row.key}>
        <span className="block">{row.text}</span>
        <span className="text-xs text-slate-400">{formatTime.format(new Date(row.time))} · {row.author ?? 'Autor histórico'}</span>
      </li>)}
    </ul>}
  </details>;
}
