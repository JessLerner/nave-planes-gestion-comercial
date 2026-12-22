import React, { useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { useActiveStaff } from './useActiveStaff';

export const HrDirectDeparture: React.FC = () => {
  const { session, user } = useAuth();
  const {rows, error, sync, snapshot} = useActiveStaff();
  const [id, setId] = useState('');
  const [date, setDate] = useState('');
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState('');
  if (!['rrhh', 'admin','direccion'].includes(user?.role || '')) return null;
  const submit = async () => {
    const selected = rows.find(entry => entry.id === id);
    if (!session || !selected || !date || !reason.trim() || sync.snapshot().changes.get(id)?.pending) return;
    if (!window.confirm('¿Confirmás la baja operativa? No elimina Legajos, ventas ni historial.')) return;
    setId(''); setDate(''); setReason(''); setMessage('');
    const ok = await sync.save({ ...selected, active:false, is_coaching:false, is_freelance:false },
      { id, direct_deactivation:true, deactivation_date:date, deactivation_reason:reason }, session.access_token);
    if (ok) setMessage('Baja operativa registrada. No se modificó FoxCRM.');
  };
  return <section className="rounded-xl border border-amber-700/60 bg-slate-900 p-4"><h4 className="font-semibold text-white">Baja operativa directa de RRHH</h4><p className="mt-1 text-xs text-slate-400">No es un aviso de baja y no genera automatizaciones en FoxCRM.</p>{error && <p role="alert">{error}</p>}
    {Array.from(snapshot.changes, ([key, change]) => change.pending && <p role="status" key={key}>Sincronizando {change.row.full_name}</p>)}
    {Array.from(snapshot.errors, ([key, text]) => <p role="alert" key={key}>{text}</p>)}
    {message && <p className="mt-3 rounded border border-slate-700 p-2 text-sm">{message}</p>}<div className="mt-3 grid gap-3 md:grid-cols-3"><select value={id} onChange={e => setId(e.target.value)} className="rounded border border-slate-700 bg-slate-950 p-2 text-sm"><option value="">Seleccionar recurso</option>{rows.map(row => <option key={row.id} value={row.id}>{row.full_name}</option>)}</select><input type="date" value={date} onChange={e => setDate(e.target.value)} className="rounded border border-slate-700 bg-slate-950 p-2 text-sm"/><input value={reason} onChange={e => setReason(e.target.value)} placeholder="Motivo obligatorio" className="rounded border border-slate-700 bg-slate-950 p-2 text-sm"/></div><button disabled={!!snapshot.imports || !rows.some(row => row.id === id) || !date || !reason} onClick={() => void submit()} className="mt-3 rounded bg-amber-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Ejecutar baja operativa</button></section>;
};
