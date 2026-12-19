import { activeDirectory, registerUpload } from './departureTransfers';
import React, { useEffect, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { getSupabaseClient } from '../../auth/supabase';
import { departureNoticeRequirement } from '../../../api/lib/departure-notice-policy';

type Resource = { id: string; full_name: string; responsible_name?: string; effective_manager_name?: string; legajo: string | null; is_coaching: boolean; is_freelance: boolean; administrative_status: string | null };
type Notice = { id: string; staff_member_id: string; staff_member_name: string; status: string; supervisor_name: string; manager_name?: string; reason: string; reported_departure_date: string; observations?: string; administrative_justification?: string; review_note?: string };
const reasons = [['RENUNCIA','Renuncia'],['DESVINCULACION_EMPRESA','Desvinculación decidida por la empresa'],['ABANDONO_INFORMADO','Abandono de puesto informado'],['FINALIZACION_CONTRATO','Finalización de contrato'],['OTRO','Otro']];
const input = 'w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100';
const blank = { staff_member_id:'', reason:'RENUNCIA', reported_departure_date:'', observations:'', administrative_justification:'' };

export const DepartureNoticesPanel: React.FC = () => {
  const { session, user } = useAuth();
  const [notices,setNotices] = useState<Notice[]>([]), [resources,setResources] = useState<Resource[]>([]), [form,setForm] = useState(blank);
  const [draftId,setDraftId] = useState(''), [file,setFile] = useState<File>(), [document,setDocument] = useState<{ storage_path:string; original_filename:string }>(), [message,setMessage] = useState(''), [selected,setSelected] = useState<Notice>(), [decisionReason,setDecisionReason] = useState(''), [busy,setBusy] = useState(false);
  const api = async (path:string, body?:unknown):Promise<any> => { const r=await fetch(path,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${session?.access_token}`,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})}); const p=await r.json(); if(!r.ok||!p.success) throw new Error(p.message||'No se pudo procesar.'); return p; };
  const [recovery,setRecovery] = useState<{storage_path:string;original_filename:string;content_type:string;size_bytes:number}>();
  const pending = React.useRef(new Map<string,string>());
  const [directoryError,setDirectoryError] = useState(false);
  const load = async () => {
    if (!session) return;
    try { setNotices((await api('/api/staff-departure-notices')).data); }
    catch { setMessage('No se pudieron cargar los avisos.'); }
    if (user?.role !== 'supervisor') return;
    try {
      setResources(await activeDirectory<Resource>(api));
      setDirectoryError(false);
    } catch {
      setResources([]);
      setDirectoryError(true);
    }
  };
  useEffect(()=>{void load();},[session,user?.role]);
  const reset = () => { setForm(blank); setDraftId(''); setFile(undefined); setDocument(undefined); };
  const save = async (send:boolean) => { try { setBusy(true); if(file&&(!['application/pdf','image/jpeg','image/png'].includes(file.type)||file.size<1||file.size>10485760))throw new Error('Seleccioná un PDF o imagen de hasta 10 MB.'); const saved=await api('/api/staff-departure-notices',{...form,action:'save',...(draftId?{id:draftId}:{})}); const id=saved.data.id; setDraftId(id);
    if(recovery){
      await api('/api/staff-departure-documents',{notice_id:id,...recovery});
      pending.current.delete(id);
      setDocument(recovery);
      setRecovery(undefined);
    } else if(file){
    const type=file.type;
    const path=await registerUpload(pending.current,id,async ()=>{
      const storage=await getSupabaseClient(); if(!storage)throw new Error('No se pudo conectar al almacenamiento privado.'); const path=`departures/${id}/telegrama-${Date.now()}-${file.name.replace(/[^a-zA-Z0-9._-]/g,'_')}`; const upload=await storage.storage.from('rrhh-legajos').upload(path,file,{contentType:type}); if(upload.error)throw upload.error; return path;
    }, path=>api('/api/staff-departure-documents',{notice_id:id,storage_path:path,original_filename:file.name,content_type:type,size_bytes:file.size})); setFile(undefined); setDocument({storage_path:path,original_filename:file.name}); } if(send){await api('/api/staff-departure-notices',{action:'submit',id});reset();setMessage('Aviso enviado. No se aplicó ninguna baja operativa.');}else setMessage('Borrador guardado.'); await load(); } catch(e){setMessage(e instanceof Error?e.message:'No se pudo guardar.'); await load();}finally{setBusy(false);} };
  const select = async (n:Notice) => { try { const result=await api(`/api/staff-departure-documents?notice_id=${n.id}`);
    setDocument(result.data?.[0]);
    setRecovery(result.pending);
    if(result.pending) pending.current.set(n.id,result.pending.storage_path);
    setMessage(''); if(n.status==='BORRADOR'){setDraftId(n.id);setForm({staff_member_id:n.staff_member_id,reason:n.reason,reported_departure_date:n.reported_departure_date,observations:n.observations||'',administrative_justification:n.administrative_justification||''});setFile(undefined);setSelected(undefined);}else setSelected(n); } catch(e){setMessage(e instanceof Error?e.message:'No se pudo abrir.');} };
  const decide = async (decision:string) => { if(!selected)return; if(['OBSERVADO','CANCELADO'].includes(decision)&&!decisionReason.trim()){setMessage('Indicá el motivo para continuar.');return;} try{setBusy(true);await api('/api/staff-departure-decisions',{notice_id:selected.id,decision,reason:decision==='CONFIRMADO'?'Aviso confirmado':decisionReason.trim()});setSelected(undefined);setDocument(undefined);setDecisionReason('');await load();setMessage('Aviso actualizado. No se aplicó ninguna baja operativa.');}catch(e){setMessage(e instanceof Error?e.message:'No se pudo procesar.');}finally{setBusy(false);} };
  const open = async () => { if(!document)return;const storage=await getSupabaseClient();const signed=await storage?.storage.from('rrhh-legajos').createSignedUrl(document.storage_path,60);if(signed?.data?.signedUrl)window.open(signed.data.signedUrl,'_blank','noopener,noreferrer'); };
  const supervisor=user?.role==='supervisor', reviewer=['rrhh','admin','direccion'].includes(user?.role||''), chosen=resources.find(r=>r.id===form.staff_member_id), requirement=chosen?departureNoticeRequirement(chosen):null;
  return <section className="space-y-5"><div><h3 className="text-lg font-bold text-white">Avisos de baja</h3><p className="text-xs text-slate-400">Un aviso no ejecuta bajas operativas.</p></div>{directoryError&&<p role="alert" className="text-amber-300">No se pudo cargar la nómina completa. <button onClick={()=>void load()}>Reintentar</button></p>}{message&&<p className="rounded border border-slate-700 bg-slate-900 p-3 text-sm">{message}</p>}
    {supervisor&&<div className="space-y-4 rounded-xl border border-slate-700 bg-slate-900 p-4"><div className="flex justify-between"><h4 className="font-semibold text-white">{draftId?'Editar borrador':'Informar una baja'}</h4>{draftId&&<button onClick={reset} disabled={busy||pending.current.has(draftId)}>Nuevo aviso</button>}</div><div className="grid gap-3 md:grid-cols-2">
      <label className="text-xs text-slate-300">Recurso<select className={input} value={form.staff_member_id} disabled={Boolean(draftId)} onChange={e=>{setDocument(undefined);setFile(undefined);setForm({...form,staff_member_id:e.target.value});}}><option value="">Seleccionar recurso</option>{resources.map(r=><option key={r.id} value={r.id}>{r.full_name}</option>)}</select></label>
      <label className="text-xs text-slate-300">Motivo<select className={input} value={form.reason} onChange={e=>setForm({...form,reason:e.target.value})}>{reasons.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>
      <label className="text-xs text-slate-300">Supervisor<input disabled className={`${input} opacity-70`} value={chosen?.responsible_name||'Derivado automáticamente'}/></label><label className="text-xs text-slate-300">Gerencia<input disabled className={`${input} opacity-70`} value={chosen?.effective_manager_name||'Derivada automáticamente'}/></label>
      <label className="text-xs text-slate-300">Fecha informada<input className={input} type="date" value={form.reported_departure_date} onChange={e=>setForm({...form,reported_departure_date:e.target.value})}/></label>
      <label className="text-xs text-slate-300">Telegrama de renuncia o despido {requirement==='telegram'?'(obligatorio para enviar)':'(opcional)'}<input className={input} disabled={busy||pending.current.has(draftId)} type="file" accept="application/pdf,image/jpeg,image/png" onChange={e=>setFile(e.target.files?.[0])}/>{recovery&&<span role="status">Carga recuperada: {recovery.original_filename}. Guardá el borrador para confirmar el adjunto.</span>}{document&&<span>Adjunto guardado: {document.original_filename}</span>}</label>
    </div>{requirement==='review'&&<p className="text-amber-300">La condición y el legajo son contradictorios. Solicitá revisión a RRHH.</p>}
    <label className="block text-xs text-slate-300">Observaciones<textarea className={input} value={form.observations} onChange={e=>setForm({...form,observations:e.target.value})}/></label><label className="block text-xs text-slate-300">Justificación administrativa<textarea className={input} value={form.administrative_justification} onChange={e=>setForm({...form,administrative_justification:e.target.value})}/></label>
    <div className="flex gap-3"><button disabled={busy} onClick={()=>void save(false)}>Guardar borrador</button><button disabled={busy||pending.current.has(draftId)||requirement==='review'||(requirement==='telegram'&&!file&&!document)} onClick={()=>void save(true)} className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Enviar aviso</button></div></div>}
    <div className="space-y-2">{notices.map(n=><article key={n.id} className="rounded-lg border border-slate-700 bg-slate-900 p-3 text-sm"><button disabled={busy||pending.current.has(draftId)} onClick={()=>void select(n)} className="w-full text-left"><b>{n.staff_member_name}</b> · {n.status.replaceAll('_',' ')}<span className="mt-1 block text-xs text-slate-400">Supervisor: {n.supervisor_name} · Gerencia: {n.manager_name||'Sin gerente'} · {reasons.find(([v])=>v===n.reason)?.[1]} · {n.reported_departure_date}</span></button>{n.review_note&&<p className="mt-1 text-amber-300">{n.review_note}</p>}</article>)}</div>
    {selected&&<div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4"><div className="w-full max-w-xl rounded-xl border border-slate-700 bg-slate-900 p-5"><div className="flex justify-between"><h4>Aviso de baja · {selected.staff_member_name}</h4><button disabled={busy} onClick={()=>{setSelected(undefined);setDocument(undefined);setDecisionReason('');}}>Cerrar</button></div><p className="mt-3 text-xs">{selected.status.replaceAll('_',' ')} · {selected.reported_departure_date}</p><p className="mt-2 text-xs">Supervisor: {selected.supervisor_name} · Gerencia: {selected.manager_name||'Sin gerente'} · {reasons.find(([value])=>value===selected.reason)?.[1]}</p>{selected.observations&&<p className="mt-2 text-xs">Observaciones: {selected.observations}</p>}<p className="mt-3 text-xs">Documento privado: {document?<button onClick={()=>void open()}>{document.original_filename}</button>:'No adjunto.'}</p>{reviewer&&['PENDIENTE_REVISION','OBSERVADO'].includes(selected.status)&&<div className="mt-4"><label className="block text-xs">Motivo para observar o cancelar<textarea className={input} value={decisionReason} onChange={e=>setDecisionReason(e.target.value)}/></label><div className="mt-3 flex gap-3"><button disabled={busy} onClick={()=>void decide('OBSERVADO')}>Observar</button><button disabled={busy} onClick={()=>void decide('CANCELADO')}>Cancelar</button><button disabled={busy} onClick={()=>void decide('CONFIRMADO')}>Confirmar</button></div></div>}</div></div>}
  </section>;
};
