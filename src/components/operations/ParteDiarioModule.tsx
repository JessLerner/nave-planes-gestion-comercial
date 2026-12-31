import React, { useEffect, useRef, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../auth/AuthProvider';
import { useOperationalCalendar } from '../../context/OperationalCalendarContext';
import { ParteDiarioForm } from './ParteDiarioForm';
import type { ReferenceData, VentaFormData } from './parteDiarioTypes';

type FormConfig = Omit<ReferenceData, 'equiposDeVenta'> & { enabled: boolean };
type Roster = {
  date: string;
  options: Array<{ team_id: string; seller_id: string; supervisor: string; seller: string }>;
};

function Entry({ token, supervisor, active }: { token: string; supervisor: boolean; active: boolean }) {
  const [config, setConfig] = useState<FormConfig>();
  const [roster, setRoster] = useState<Roster>();
  const [rosterUnavailable, setRosterUnavailable] = useState(false);
  const [feedback, setFeedback] = useState<{ success: boolean; text: string }>();
  const [formKey, setFormKey] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [uncertainSale, setUncertainSale] = useState<VentaFormData>();
  const submittingRef = useRef(false);
  const { activePeriod, today, loading: calendarLoading, error: calendarError } = useOperationalCalendar();

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/parte-diario', {
      cache: 'no-store', signal: controller.signal, headers: { Authorization: 'Bearer ' + token },
    }).then(async response => {
      const payload = await response.json();
      if (!response.ok || !payload.success) throw Error(payload.message || 'No se pudo leer el catálogo oficial.');
      if (!controller.signal.aborted) setConfig(payload);
    }).catch(error => {
      if (!controller.signal.aborted) setFeedback({ success: false, text: error.message });
    });
    return () => controller.abort();
  }, [token]);

  useEffect(() => {
    if (!active) return;
    let request: AbortController | undefined;
    const refresh = async () => {
      if (document.visibilityState !== 'visible') return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      const timeout = window.setTimeout(() => {
        controller.abort();
        if (request === controller) setRosterUnavailable(true);
      }, 5000);
      try {
        const response = await fetch('/api/parte-diario?view=roster', {
          cache: 'no-store', signal: controller.signal, headers: { Authorization: 'Bearer ' + token },
        });
        const result = await response.json();
        if (!response.ok || !result.success || !Array.isArray(result.options)) throw Error('roster_unavailable');
        if (!controller.signal.aborted) {
          setRoster(previous => previous && previous.date === result.date &&
            JSON.stringify(previous.options) === JSON.stringify(result.options)
            ? previous : { date: result.date, options: result.options });
          setRosterUnavailable(false);
        }
      } catch {
        if (!controller.signal.aborted) setRosterUnavailable(true);
      } finally {
        window.clearTimeout(timeout);
        if (request === controller) request = undefined;
      }
    };
    void refresh();
    // BroadcastChannel covers same-device tabs; polling covers other devices and sessions.
    const timer = window.setInterval(() => { if (!request) void refresh(); }, 5000);
    window.addEventListener('naveplan:roster-updated', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      request?.abort();
      window.clearInterval(timer);
      window.removeEventListener('naveplan:roster-updated', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active, token]);

  const submit = async (sale: VentaFormData, reconcile = false) => {
    if (submittingRef.current || !config?.enabled || (!reconcile && (!activePeriod || rosterUnavailable || sale.fecha !== today))) return;
    submittingRef.current = true;
    setSubmitting(true);
    setFeedback(undefined);
    try {
      const response = await fetch('/api/parte-diario', {
        method: 'POST', cache: 'no-store',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(sale),
      });
      const result = await response.json();
      if (!response.ok || !result.success || result.idVenta !== sale.idVenta) {
        if (response.status >= 500 || response.ok || reconcile) setUncertainSale(sale);
        setFeedback({ success: false, text: result.message || 'No se confirmó la carga. Conservá el formulario y reintentá.' });
        return;
      }
      setUncertainSale(undefined);
      setFormKey(key => key + 1);
      setFeedback({ success: true, text: 'Venta confirmada en Google Sheets y sincronizada con OP Cantadas.' });
      window.dispatchEvent(new Event('naveplan:sales-updated'));
    } catch (error) {
      setUncertainSale(sale);
      setFeedback({ success: false, text: 'Se interrumpió la confirmación. Reintentá la misma venta para consultar su estado.' });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const { selectedTeamId } = useApp();
  const teams = new Map<string, ReferenceData['equiposDeVenta'][number]>();
  for (const row of roster?.options ?? []) {
    if (selectedTeamId !== 'all' && row.team_id !== selectedTeamId) continue;
    const team = teams.get(row.team_id) ?? { id: row.team_id, supervisor: row.supervisor, vendedores: [] };
    team.vendedores.push({ id: row.seller_id, name: row.seller });
    teams.set(team.id, team);
  }
  const equiposDeVenta = [...teams.values()];
  return (
    <section className="space-y-4" aria-label="Parte Diario">
      {feedback && <p role={feedback.success ? 'status' : 'alert'} className="rounded-xl border border-slate-700 p-4 text-sm text-slate-100">{feedback.text}</p>}
      {uncertainSale && (
        <button type="button" disabled={submitting || !config?.enabled}
          className="rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          onClick={() => void submit(uncertainSale, true)}>
          Reintentar confirmación de la misma venta
        </button>
      )}
      {!config && !feedback && <p role="status">Consultando el catálogo oficial…</p>}
      {rosterUnavailable && <p role="status">No se pudo actualizar Legajos. Se conservó el formulario mientras se restablece la consulta.</p>}
      {config && !config.enabled && <p role="status">La carga de Parte Diario está deshabilitada.</p>}
      {calendarLoading && <p role="status">Consultando el período comercial vigente…</p>}
      {calendarError && <p role="alert">{calendarError}</p>}
      {!calendarLoading && !calendarError && !activePeriod &&
        <p role="status">Sin período comercial vigente para registrar nuevas ventas.</p>}
      {roster && equiposDeVenta.length === 0 && <p role="status">No hay vendedores activos en tus equipos comerciales.</p>}
      {config && roster && (
        <fieldset disabled={!config.enabled || !activePeriod || roster.date !== today || submitting || rosterUnavailable || !!uncertainSale}>
          <ParteDiarioForm key={formKey}
            referenceData={{ modelosYPrecios: config.modelosYPrecios, origenesDatos: config.origenesDatos, usadoPricing: config.usadoPricing, equiposDeVenta }}
            initialValues={{ fecha: roster.date }}
            fixedTeamId={supervisor || selectedTeamId !== 'all' ? equiposDeVenta[0]?.id ?? '' : undefined}
            isSubmitting={submitting}
            onSubmit={config.enabled ? submit : undefined} />
        </fieldset>
      )}
    </section>
  );
}

export const ParteDiarioModule: React.FC<{ active: boolean }> = ({ active }) => {
  const { currentUser } = useApp();
  const { session } = useAuth();
  if (currentUser.role === 'gerente' || currentUser.role === 'direccion') {
    return <p className="text-sm text-slate-300">Consultá las ventas de tu alcance en OP Cantadas.</p>;
  }
  if (!session || (currentUser.role !== 'supervisor' && currentUser.role !== 'admin')) return null;
  return <Entry token={session.access_token} supervisor={currentUser.role === 'supervisor'} active={active} />;
};
