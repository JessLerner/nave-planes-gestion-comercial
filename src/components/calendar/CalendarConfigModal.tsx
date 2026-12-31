import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { useOperationalCalendar } from '../../context/OperationalCalendarContext';
import { argentinaDate } from '../../utils/commercialPeriod';
import { calculateWorkingDays } from '../../utils/businessLogic';
import { adjacentCalendarMonth, calendarDays, formatOperationalDate, isOperationalDate, periodState, type OperationalPeriod } from '../../utils/operationalCalendar';

type CalendarConfigModalProps = { isOpen: boolean; onClose: () => void };
const field = 'rounded border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white';
const states = { open: 'Abierto', closed: 'Cerrado', future: 'Futuro' } as const;
const monthLabel = new Intl.DateTimeFormat('es-AR', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export function CalendarConfigModal({ isOpen, onClose }: CalendarConfigModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const calendar = useOperationalCalendar();
  const { session, user } = useAuth();
  const [createRequested, setCreateRequested] = useState(false);
  const [created, setCreated] = useState(false);
  const canEdit = user?.role === 'admin' || user?.role === 'direccion';
  const firstPeriod = canEdit && !calendar.loading && !calendar.error && calendar.periods.length === 0;
  const creating = canEdit && (createRequested || firstPeriod);
  const period = creating ? undefined : calendar.selected;
  const close = () => {
    setCreateRequested(false);
    setCreated(false);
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
      {creating && canEdit && <PeriodDates key="new" today={calendar.today} token={session?.access_token ?? ''}
        templates={calendar.periods} editable onSaved={saved => {
          calendar.acceptSave(saved);
          setCreateRequested(false);
          setCreated(true);
        }} onConflict={calendar.refresh} />}
      {period && <PeriodDates key={period.id}
        period={period} today={calendar.today} token={session?.access_token ?? ''}
        editable={canEdit && periodState(period, calendar.today) !== 'closed'}
        onSaved={calendar.acceptSave} onConflict={calendar.refresh} />}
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
  const [advanceDeadline, setAdvanceDeadline] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ success: boolean; message: string }>();
  const valid = isOperationalDate(start) && isOperationalDate(end) && start <= end;
  const days = valid ? calculateWorkingDays(start, end, today) : null;
  const changed = base ? start !== base.start || end !== base.end : Boolean((!templates?.length || templateId) && isOperationalDate(advanceDeadline));

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable || !valid || saving || !changed) return;
    setSaving(true);
    setNotice(undefined);
    try {
      const response = await fetch('/api/commercial-calendar', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(base
          ? { id: base.id, start, end, previousStart: base.start, previousEnd: base.end }
          : { templateId: templateId || null, start, end, advanceDeadline }),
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
      onSaved(payload.period);
      setNotice({ success: true, message: 'Fechas guardadas.' });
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
    {!base && <div className="grid gap-3 sm:grid-cols-2">
      {templates?.length ? <label className="grid gap-1 text-sm">Plantilla con parámetros vigentes
        <select className={field} value={templateId} required onChange={event => setTemplateId(event.target.value)}>
          <option value="">Elegí una plantilla</option>
          {templates?.map(item => <option key={item.id} value={item.id}>
            {formatOperationalDate(item.start)} al {formatOperationalDate(item.end)}
          </option>)}
        </select>
      </label> : <p className="text-sm text-slate-300">El primer período se crea con el monto de adelantos en cero.</p>}
      <label className="grid gap-1 text-sm">Vencimiento de adelantos ya aprobado
        <input className={field} type="date" required value={advanceDeadline}
          onChange={event => setAdvanceDeadline(event.target.value)} />
      </label>
    </div>}
    {!valid && (start || end) && <p role="alert" className="text-sm text-red-300">El inicio debe ser igual o anterior al cierre.</p>}
    {days && <dl className="grid grid-cols-3 gap-2 rounded-lg bg-slate-950 p-3 text-sm">
      {([['Laborables', days.totalWorkingDays], ['Transcurridos', days.elapsedWorkingDays],
        ['Restantes', days.remainingWorkingDays]] as const).map(([label, value]) => <div key={label}>
        <dt className="text-slate-400">{label}</dt><dd className="font-semibold tabular-nums">{value}</dd>
      </div>)}
    </dl>}
    {notice && <p role={notice.success ? 'status' : 'alert'} className={notice.success ? 'text-emerald-300' : 'text-red-300'}>{notice.message}</p>}
    {editable && <div className="flex flex-wrap gap-2">
      <button type="submit" disabled={!valid || !changed || saving}
        className="rounded bg-blue-700 px-4 py-2 text-sm font-medium disabled:opacity-50">{saving ? 'Guardando…' : 'Guardar fechas'}</button>
      {base && period && (base.start !== period.start || base.end !== period.end) && <button type="button" className={field} onClick={() => {
        setBase(period); setStart(period.start); setEnd(period.end); setNotice(undefined);
      }}>Cargar fechas vigentes</button>}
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
