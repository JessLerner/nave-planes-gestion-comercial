import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { useOperationalCalendar } from '../../context/OperationalCalendarContext';
import { argentinaDate } from '../../utils/commercialPeriod';
import { calculateWorkingDays } from '../../utils/businessLogic';
import {
  adjacentCalendarMonth, calendarDays, defaultPeriodParameters, formatOperationalDate, isOperationalDate, isPeriodParameters,
  maxPeriodAdvanceAmount, maxPeriodCount, periodState, samePeriodParameters, type OperationalPeriod, type OperationalPeriodParameters,
} from '../../utils/operationalCalendar';

type CalendarConfigModalProps = { isOpen: boolean; onClose: () => void };
const field = 'rounded border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white';
const states = { open: 'Abierto', closed: 'Cerrado', future: 'Futuro' } as const;
const monthLabel = new Intl.DateTimeFormat('es-AR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const parameterFields = [
  { key: 'minSalesForAdvance', label: 'Ventas mínimas para solicitar un adelanto', step: '1', max: maxPeriodCount },
  { key: 'maxAdvanceAmount', label: 'Importe máximo de adelanto ($)', step: '0.01', max: maxPeriodAdvanceAmount },
  { key: 'defaultTeamTargetPerSeller', label: 'Objetivo base por vendedor', step: '1', max: maxPeriodCount },
] as const;

function parameterInputs(parameters: OperationalPeriodParameters = defaultPeriodParameters) {
  return {
    minSalesForAdvance: String(parameters.minSalesForAdvance),
    maxAdvanceAmount: parameters.maxAdvanceAmount,
    defaultTeamTargetPerSeller: String(parameters.defaultTeamTargetPerSeller),
  };
}

export function CalendarConfigModal({ isOpen, onClose }: CalendarConfigModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const calendar = useOperationalCalendar();
  const { session, user } = useAuth();
  const [createRequested, setCreateRequested] = useState(false);
  const [created, setCreated] = useState(false);
  const [closedOn, setClosedOn] = useState('');
  const canEdit = user?.role === 'admin' || user?.role === 'direccion';
  const firstPeriod = canEdit && !calendar.loading && !calendar.error && calendar.periods.length === 0;
  const creating = canEdit && (createRequested || firstPeriod);
  const period = creating ? undefined : calendar.selected;
  const close = () => {
    setCreateRequested(false);
    setCreated(false);
    setClosedOn('');
    onClose();
  };
  useEffect(() => {
    const dialog = ref.current;
    if (isOpen && !dialog?.open) dialog?.showModal();
    if (!isOpen && dialog?.open) dialog.close();
  }, [isOpen]);

  return <dialog ref={ref} aria-labelledby="operational-calendar-title" onCancel={close}
    className="m-auto max-h-[90dvh] w-[min(94vw,36rem)] overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 p-4 text-white backdrop:bg-black/75 sm:p-6">
    {isOpen && <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <h2 className="text-lg font-semibold" id="operational-calendar-title">Calendario operativo</h2>
        <button type="button" onClick={close} className={field} aria-label="Cerrar calendario">✕</button>
      </div>
      {calendar.loading && <p role="status">Consultando períodos…</p>}
      {calendar.error && <p role="alert">{calendar.error} <button type="button" className="underline" onClick={calendar.refresh}>Reintentar</button></p>}
      {!calendar.loading && !calendar.error && <label className="grid gap-1 text-sm">
        Período oficial
        <select className={field} value={creating ? 'new' : calendar.periodId} onChange={event => {
          const value = event.target.value;
          setCreateRequested(value === 'new');
          setCreated(false);
          setClosedOn('');
          if (!value) calendar.returnToCurrent();
          const chosen = calendar.periods.find(item => item.id === value);
          if (chosen) calendar.selectOfficial(chosen);
        }}>
          <option value="">{calendar.activePeriod ? 'Período vigente (automático)' : 'Sin período vigente'}</option>
          {canEdit && <option value="new">Crear período</option>}
          {calendar.periods.map(item => <option key={item.id} value={item.id}>
            {formatOperationalDate(item.start)} al {formatOperationalDate(item.end)} · {states[periodState(item, calendar.today)]}
          </option>)}
        </select>
      </label>}
      {!calendar.loading && !calendar.error && !calendar.periods.length && <p>No hay períodos oficiales configurados.</p>}
      {created && <p role="status" className="text-emerald-300">Período creado.</p>}
      {closedOn && <p role="status" className="text-emerald-300">Período cerrado el {formatOperationalDate(closedOn)}. Podés consultarlo en el selector.</p>}
      {creating && canEdit && <PeriodDates key="new" today={calendar.today} token={session?.access_token ?? ''}
        templates={calendar.periods} editable onSaved={saved => {
          calendar.acceptSave(saved);
          setCreateRequested(false);
          setCreated(true);
        }} onConflict={calendar.refresh} />}
      {period && <PeriodDates key={period.id}
        period={period} today={calendar.today} token={session?.access_token ?? ''}
        editable={canEdit && periodState(period, calendar.today) !== 'closed'}
        onSaved={saved => {
          calendar.acceptSave(saved);
          if (saved.closed) setClosedOn(saved.end);
        }} onConflict={calendar.refresh} />}
    </div>}
  </dialog>;
}

function PeriodDates({ period, templates, today, token, editable, onSaved, onConflict }: {
  period?: OperationalPeriod; templates?: OperationalPeriod[]; today: string; token: string; editable: boolean;
  onSaved: (period: OperationalPeriod) => void; onConflict: () => void;
}) {
  const [base, setBase] = useState(period);
  const [start, setStart] = useState(period?.start ?? '');
  const [end, setEnd] = useState(period?.end ?? '');
  const [templateId, setTemplateId] = useState('');
  const [parameterDraft, setParameterDraft] = useState(() => parameterInputs(period?.parameters));
  const [advanceDeadline, setAdvanceDeadline] = useState(period?.advanceDeadline ?? '');
  const [exclusionsText, setExclusionsText] = useState(period?.exclusions?.join(', ') ?? '');
  const [confirmClose, setConfirmClose] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ success: boolean; message: string }>();
  const valid = isOperationalDate(start) && isOperationalDate(end) && start <= end;
  const exclusions = [...new Set(exclusionsText.split(/[\s,]+/).filter(Boolean))].sort();
  const validExclusions = exclusions.every(date => isOperationalDate(date) && date >= start && date <= end);
  const exclusionsChanged = exclusions.join(', ') !== (base?.exclusions?.join(', ') ?? '');
  const days = valid && (validExclusions || !editable) ? calculateWorkingDays(start, end, today, exclusions) : null;
  const deadlineChanged = base && advanceDeadline !== (base.advanceDeadline ?? '');
  const validDeadline = (!deadlineChanged && base) || isOperationalDate(advanceDeadline);
  const showParameters = !base || Boolean(base.parameters);
  const parameters = {
    minSalesForAdvance: parameterDraft.minSalesForAdvance === '' ? NaN : Number(parameterDraft.minSalesForAdvance),
    maxAdvanceAmount: parameterDraft.maxAdvanceAmount,
    defaultTeamTargetPerSeller: parameterDraft.defaultTeamTargetPerSeller === '' ? NaN : Number(parameterDraft.defaultTeamTargetPerSeller),
  };
  const validParameters = !showParameters || isPeriodParameters(parameters);
  const parametersChanged = showParameters && !samePeriodParameters(base?.parameters, parameters);
  const changed = base
    ? start !== base.start || end !== base.end || deadlineChanged || exclusionsChanged || parametersChanged
    : true;
  const canClose = editable && period && periodState(period, today) === 'open';

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable || !valid || !validDeadline || !validExclusions || !validParameters || saving || !changed || confirmClose) return;
    await submit(base
      ? { id: base.id, start, end, previousStart: base.start, previousEnd: base.end,
          exclusions, previousExclusions: base.exclusions ?? [],
          ...(parametersChanged ? { parameters, previousParameters: base.parameters } : {}),
          ...(deadlineChanged ? { advanceDeadline, previousAdvanceDeadline: base.advanceDeadline } : {}) }
      : { templateId: templateId || null, start, end, advanceDeadline, exclusions, parameters });
  }

  async function submit(body: Record<string, unknown>) {
    setSaving(true);
    setNotice(undefined);
    try {
      const response = await fetch('/api/commercial-calendar', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = await response.json();
      if (!response.ok || !payload.period) {
        setNotice({ success: false, message: payload.message || 'El servidor no confirmó el guardado.' });
        if (response.status === 409) onConflict();
        return;
      }
      setBase(payload.period);
      setStart(payload.period.start);
      setEnd(payload.period.end);
      setAdvanceDeadline(payload.period.advanceDeadline ?? '');
      setParameterDraft(parameterInputs(payload.period.parameters));
      setExclusionsText(payload.period.exclusions?.join(', ') ?? '');
      setConfirmClose(false);
      onSaved(payload.period);
      setNotice({ success: true, message: 'Configuración guardada.' });
    } catch {
      setNotice({ success: false, message: 'El servidor no confirmó el guardado.' });
    } finally {
      setSaving(false);
    }
  }

  return <form onSubmit={save} className="space-y-4">
    <div className="grid gap-4 sm:grid-cols-2">
      <DateField label="Inicio operativo" value={start} disabled={!editable || saving} onChange={setStart} />
      <DateField label="Cierre operativo" value={end} disabled={!editable || saving} onChange={setEnd} />
    </div>
    {!base && Boolean(templates?.length) && <label className="grid gap-1 text-sm">Plantilla (opcional)
        <select className={field} value={templateId} disabled={saving} onChange={event => {
          const value = event.target.value;
          setTemplateId(value);
          setParameterDraft(parameterInputs(templates?.find(item => item.id === value)?.parameters));
        }}>
          <option value="">Sin plantilla</option>
          {templates?.filter(item => item.parameters).map(item => <option key={item.id} value={item.id}>
            {formatOperationalDate(item.start)} al {formatOperationalDate(item.end)}
          </option>)}
        </select>
        {templateId && <span className="text-slate-300" role="status">Los valores de la plantilla están en los campos de abajo. Podés editarlos antes de guardar.</span>}
    </label>}
    {showParameters && <fieldset className="grid gap-3 sm:grid-cols-2">
      <legend className="mb-2 text-sm font-semibold">Parámetros del período</legend>
      {parameterFields.map(({ key, label, step, max }) => <label key={key} className="grid gap-1 text-sm">
        {label}
        <input className={`${field} min-w-0 w-full`} type="number" min="0" max={max} step={step} required
          disabled={!editable || saving} value={parameterDraft[key]}
          onChange={event => setParameterDraft({ ...parameterDraft, [key]: event.target.value })} />
      </label>)}
    </fieldset>}
    <label className="grid gap-1 text-sm">Vencimiento de adelantos
      <input className={field} type="date" required disabled={!editable || saving} value={advanceDeadline}
        onChange={event => setAdvanceDeadline(event.target.value)} />
    </label>
    {(editable || exclusions.length > 0) && <label className="grid gap-1 text-sm">Días excluidos del cálculo comercial
      <input className={field} value={exclusionsText} disabled={!editable || saving} placeholder="AAAA-MM-DD, AAAA-MM-DD"
        onChange={event => setExclusionsText(event.target.value)} />
    </label>}
    {!validExclusions && editable && <p role="alert" className="text-sm text-red-300">Ingresá fechas válidas dentro del período.</p>}
    {!valid && (start || end) && <p role="alert" className="text-sm text-red-300">El inicio debe ser igual o anterior al cierre.</p>}
    {days && <dl className="grid grid-cols-3 gap-2 rounded-lg bg-slate-950 p-3 text-sm">
      {([['Laborables', days.totalWorkingDays], ['Transcurridos', days.elapsedWorkingDays],
        ['Restantes', days.remainingWorkingDays]] as const).map(([label, value]) => <div key={label}>
        <dt className="text-slate-400">{label}</dt><dd className="font-semibold tabular-nums">{value}</dd>
      </div>)}
    </dl>}
    {notice && <p role={notice.success ? 'status' : 'alert'} className={notice.success ? 'text-emerald-300' : 'text-red-300'}>{notice.message}</p>}
    {editable && <div className="flex flex-wrap gap-2">
      <button type="submit" disabled={!valid || !validDeadline || !validExclusions || !validParameters || !changed || saving || confirmClose}
        className="rounded bg-blue-700 px-4 py-2 text-sm font-medium disabled:opacity-50">{saving ? 'Guardando…' : 'Guardar configuración'}</button>
      {base && period && (base.start !== period.start || base.end !== period.end || base.advanceDeadline !== period.advanceDeadline ||
          !samePeriodParameters(base.parameters, period.parameters) ||
          base.exclusions?.join(', ') !== period.exclusions?.join(', ')) &&
        <button type="button" className={field} onClick={() => {
        setBase(period); setStart(period.start); setEnd(period.end);
        setAdvanceDeadline(period.advanceDeadline ?? ''); setExclusionsText(period.exclusions?.join(', ') ?? '');
        setParameterDraft(parameterInputs(period.parameters));
        setNotice(undefined);
      }}>Cargar configuración vigente</button>}
      {canClose && !confirmClose && <button type="button" className={field} disabled={saving}
        onClick={() => setConfirmClose(true)}>Cerrar período</button>}
    </div>}
    {canClose && confirmClose && base && <div className="space-y-2 rounded-lg border border-amber-700 p-3 text-sm">
      <p>El cierre efectivo será el {formatOperationalDate(today)}. El período quedará disponible para consulta histórica.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={saving} className="rounded bg-amber-700 px-4 py-2 disabled:opacity-50"
          onClick={() => void submit({ action: 'close', id: base.id, previousStart: base.start, previousEnd: base.end, closeDate: today })}>
          Confirmar cierre
        </button>
        <button type="button" disabled={saving} className={field} onClick={() => setConfirmClose(false)}>Cancelar</button>
      </div>
    </div>}
  </form>;
}

function DateField({ label, value, disabled, onChange }: {
  label: string; value: string; disabled: boolean; onChange: (date: string) => void;
}) {
  const id = useId();
  const [month, setMonth] = useState('');
  return <div className="min-w-0 text-sm">
    <label htmlFor={id} className="block pb-1">{label}</label>
    <input id={id} type="date" className={`${field} w-full`} required value={value}
      min="2000-01-01" max="2099-12-31" disabled={disabled} onChange={event => onChange(event.target.value)} />
    {!disabled && <button type="button" className="mt-1 text-blue-300 underline" aria-expanded={Boolean(month)}
      onClick={() => setMonth(month ? '' : (isOperationalDate(value) ? value.slice(0, 7) : argentinaDate().slice(0, 7)))}>Minicalendario</button>}
    {month && !disabled && <div className="mt-2 rounded border border-slate-700 p-2">
      <div className="mb-2 flex items-center justify-between">
        <button type="button" aria-label="Mes anterior" disabled={month <= '2000-01'} onClick={() => setMonth(adjacentCalendarMonth(month, -1))}>‹</button>
        <span aria-live="polite" className="capitalize">{monthLabel.format(new Date(month + '-01T00:00:00Z'))}</span>
        <button type="button" aria-label="Mes siguiente" disabled={month >= '2099-12'} onClick={() => setMonth(adjacentCalendarMonth(month, 1))}>›</button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center">
        {['Lu','Ma','Mi','Ju','Vi','Sá','Do'].map(day => <span key={day} className="text-xs text-slate-400">{day}</span>)}
        {calendarDays(month).map((date, index) => date
          ? <button key={date} type="button" aria-label={formatOperationalDate(date)} aria-pressed={date === value}
              className="rounded py-1 tabular-nums hover:bg-slate-700 aria-pressed:bg-blue-700"
              onClick={() => { onChange(date); setMonth(''); document.getElementById(id)?.focus(); }}>{Number(date.slice(-2))}</button>
          : <span key={index} aria-hidden="true" />)}
      </div>
    </div>}
  </div>;
}
