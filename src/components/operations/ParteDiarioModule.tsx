import React, { useEffect, useRef, useState } from 'react';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../auth/AuthProvider';
import { ParteDiarioForm } from './ParteDiarioForm';
import type { ReferenceData, VentaFormData } from './parteDiarioTypes';

type FormConfig = Omit<ReferenceData, 'equiposDeVenta'> & {
  date: string;
  enabled: boolean;
  options: Array<{ team_id: string; seller_id: string; supervisor: string; seller: string }>;
};

function Entry({ token, supervisor }: { token: string; supervisor: boolean }) {
  const [config, setConfig] = useState<FormConfig>();
  const [feedback, setFeedback] = useState<{ success: boolean; text: string }>();
  const [formKey, setFormKey] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);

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

  const submit = async (sale: VentaFormData) => {
    if (submittingRef.current || !config?.enabled) return;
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
        throw Error(result.message || 'No se confirmó la carga. Conservá el formulario y reintentá.');
      }
      setFormKey(key => key + 1);
      setFeedback({ success: true, text: 'Venta confirmada en Google Sheets y sincronizada con OP Cantadas.' });
      window.dispatchEvent(new Event('naveplan:roster-updated'));
    } catch (error) {
      setFeedback({ success: false, text: error instanceof Error ? error.message : 'No se confirmó la carga.' });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const teams = new Map<string, ReferenceData['equiposDeVenta'][number]>();
  for (const row of config?.options ?? []) {
    const team = teams.get(row.team_id) ?? { id: row.team_id, supervisor: row.supervisor, vendedores: [] };
    team.vendedores.push({ id: row.seller_id, name: row.seller });
    teams.set(team.id, team);
  }
  const equiposDeVenta = [...teams.values()];
  return (
    <section className="space-y-4" aria-label="Parte Diario">
      {feedback && <p role={feedback.success ? 'status' : 'alert'} className="rounded-xl border border-slate-700 p-4 text-sm text-slate-100">{feedback.text}</p>}
      {!config && !feedback && <p role="status">Consultando el catálogo oficial…</p>}
      {config && !config.enabled && <p role="status">La carga de Parte Diario está deshabilitada.</p>}
      {config?.enabled && equiposDeVenta.length === 0 && <p role="status">No hay vendedores activos en tus equipos comerciales.</p>}
      {config && equiposDeVenta.length > 0 && (
        <fieldset disabled={!config.enabled || submitting}>
          <ParteDiarioForm key={formKey}
            referenceData={{ modelosYPrecios: config.modelosYPrecios, origenesDatos: config.origenesDatos, usadoPricing: config.usadoPricing, equiposDeVenta }}
            initialValues={{ fecha: config.date, equipoVenta: supervisor ? equiposDeVenta[0]?.id : '' }}
            fixedTeam={supervisor}
            isSubmitting={submitting}
            onSubmit={config.enabled ? submit : undefined} />
        </fieldset>
      )}
    </section>
  );
}

export const ParteDiarioModule: React.FC = () => {
  const { currentUser } = useApp();
  const { session } = useAuth();
  if (currentUser.role === 'gerente' || currentUser.role === 'direccion') {
    return <p className="text-sm text-slate-300">Consultá las ventas de tu alcance en OP Cantadas.</p>;
  }
  if (!session || (currentUser.role !== 'supervisor' && currentUser.role !== 'admin')) return null;
  return <Entry token={session.access_token} supervisor={currentUser.role === 'supervisor'} />;
};
