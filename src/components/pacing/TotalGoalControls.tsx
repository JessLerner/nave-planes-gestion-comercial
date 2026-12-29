import { useEffect, useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import { useOperationalCalendar } from '../../context/OperationalCalendarContext';
import type { Report } from './PacingDashboard';

export type TotalGoalRevision = { id: string; team_id: string | null; kind: 'proposal'|'approval'|'direction'|'manager'; value: number; proposal_id: string | null };

export type TotalGoalSnapshot = {key:string;token:string;rows:TotalGoalRevision[]};

export function TotalGoalControls({ report, snapshot, setSnapshot, sectionLabel, onSaved }: {
  report?: Report; snapshot: TotalGoalSnapshot|null; setSnapshot: (snapshot: TotalGoalSnapshot|null) => void; sectionLabel?: string; onSaved?: () => void;
}) {
  const { user, session } = useAuth();
  const calendar = useOperationalCalendar();
  const period = sectionLabel && report
    ? calendar.periods.find(item => item.start === report.period.start && item.end === report.period.end)
    : calendar.selected;
  const token = session?.access_token;
  const key = period?.id;
  const director = user?.role === 'admin' || user?.role === 'direccion';
  const manager = user?.role === 'gerente';
  const supervisor = user?.role === 'supervisor';
  const [refresh,setRefresh] = useState(0);
  const [open,setOpen] = useState(true);
  const [action,setAction] = useState('company');
  const [message,setMessage] = useState('');
  const [busy,setBusy] = useState(false);

  useEffect(() => {
    if (!key || !token) return;
    const controller = new AbortController();
    fetch('/api/commercial-goals?view=total&period='+encodeURIComponent(key), {
      headers:{Authorization:'Bearer '+token},signal:controller.signal,cache:'no-store',
    }).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!controller.signal.aborted && Array.isArray(data.rows)) setSnapshot({key,token,rows:data.rows});
    }).catch(() => { if(!controller.signal.aborted) setSnapshot(null); });
    return () => controller.abort();
  },[key,token,refresh,setSnapshot]);

  if (!report || !period || !token || !(director || manager || supervisor)) return null;
  const teams = report.teams.filter(team=>team.id!=='exception');
  const rows = snapshot && snapshot.key===key && snapshot.token===token ? snapshot.rows : null;
  const match = (team:string|null,kind:TotalGoalRevision['kind']) => rows?.find(row=>row.team_id===team && row.kind===kind);
  const editable = report.period.open && report.period.start===period.start && report.period.end===period.end;
  const field='w-auto rounded border border-slate-600 bg-slate-950 px-2 py-1';
  async function post(path:string, payload:object) {
    if (busy) return;
    setBusy(true);
    try {
      const response=await fetch(path,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(payload)});
      const data=await response.json();
      if(!response.ok) throw new Error(data.message);
      if(path.endsWith('calendar')) calendar.acceptSave(data.period);
      setMessage('Guardado.');setRefresh(n=>n+1);onSaved?.();
    } catch(error) {
      setMessage(error instanceof Error?error.message:'No se pudo guardar.');
    } finally {setBusy(false);}
  }
  const save = (team:string|null,kind:TotalGoalRevision['kind'],value:number) => post('/api/commercial-goals',{
    view:'total',periodId:key,teamId:team,kind,value,expectedRevision:match(team,kind)?.id??null,
    proposalId:kind==='approval'?match(team,'proposal')?.id??null:null,
  });
  return <>
    <details open={open} onToggle={e=>setOpen(e.currentTarget.open)} className="rounded-xl border border-slate-700 bg-slate-900 p-4">
      <summary className="cursor-pointer font-semibold">{sectionLabel ?? 'Configurar objetivo total y período'}</summary>
      {director && <label className="mt-2 flex gap-2">Acción <select className={field} value={action} onChange={e=>setAction(e.target.value)}>
        <option value="company">Meta de empresa</option><option value="team">Meta de equipo</option><option value="calendar">Período y exclusiones</option>
      </select></label>}
      {director && action==='calendar' ? <form key={key+'/'+period.start+'/'+period.end} className="mt-2 flex flex-wrap items-end gap-2" onSubmit={e=>{
        e.preventDefault();
        const input=new FormData(e.currentTarget);
        void post('/api/commercial-calendar',{id:key,previousStart:period.start,previousEnd:period.end,
          start:input.get('start'),end:input.get('end'),exclusions:String(input.get('exclusions')??'').split(/[\s,]+/).filter(Boolean)});
      }}>
        <label>Desde <input className={field} type="date" name="start" defaultValue={period.start} required /></label>
        <label>Hasta <input className={field} type="date" name="end" defaultValue={period.end} required /></label>
        <label>Excluir fechas <input className={field} name="exclusions" placeholder="AAAA-MM-DD" defaultValue={period.exclusions?.join(', ')} /></label>
        <button disabled={busy}>Guardar</button>
      </form> : !rows || !editable ? <p className="mt-2 text-sm text-slate-300">Edición de metas totales no disponible para este período.</p>
      : manager ? teams.map(team=>{
        const proposal=match(team.id,'proposal');
        const assigned = match(team.id, 'manager');
        return <div key={team.id} className="space-y-2 py-2">
          <form key={assigned?.id} className="flex flex-wrap items-end gap-2" onSubmit={e=>{
            e.preventDefault(); void save(team.id,'manager',Number(new FormData(e.currentTarget).get('value')));
          }}>
            <label>{team.name} · Meta de Gerencia <input className={field+' w-24'} name="value" type="number"
              min={0} max={2147483647} step={1} required defaultValue={assigned?.value} /></label>
            <button disabled={busy}>Guardar meta</button>
          </form>
          {proposal && match(team.id,'approval')?.proposal_id!==proposal.id &&
            <ApprovalRow key={proposal.id} name={team.name} value={proposal.value} busy={busy} accept={value=>void save(team.id,'approval',value)} />}
        </div>;
      }) : (director && action==='company' ? [{id:null,name:'Empresa'}] : teams).map(team=>{
        if(supervisor&&teams.length!==1)return null;
        const kind=supervisor?'proposal':'direction';
        const saved=match(team.id,kind);
        return <form key={String(team.id)+kind+saved?.id} className="mt-2 flex flex-wrap items-end gap-2" onSubmit={e=>{
          e.preventDefault();void save(team.id,kind,Number(new FormData(e.currentTarget).get('value')));
        }}>
          <label>{team.name} · {supervisor?'Propuesta':'Meta'} <input className={field+' w-24'} name="value" type="number"
            min={0} max={2147483647} step={1} required defaultValue={saved?.value} /></label>
          <button disabled={busy}>Guardar</button>
        </form>;
      })}
    </details>
    {message && <p role="status" className="text-sm">{message}</p>}
    {rows?.length ? <div className="space-y-2 text-sm">
      {director && match(null,'direction') && <p>Meta de empresa · {match(null,'direction')?.value}</p>}
      {teams.map(team=>{
        const proposal=match(team.id,'proposal'),approved=match(team.id,'approval'),official=match(team.id,'direction');
        const assigned=match(team.id,'manager');
        if(!proposal&&!approved&&!official&&!assigned)return null;
        return <p key={team.id}><strong>{team.name}</strong> · Propuesta {proposal?.value??'—'}
          {proposal && (approved?.proposal_id===proposal.id?' (aprobada)':' (pendiente)')}
          {' · Aprobada '}{approved?.value??'—'}{' · Gerencia '}{assigned?.value??'—'}{' · Dirección y Administración '}{official?.value??'—'}</p>;
      })}
    </div> : null}
  </>;
}

function ApprovalRow({name,value,busy,accept}:{name:string;value:number;busy:boolean;accept:(value:number)=>void}) {
  const [edit,setEdit]=useState(false);
  return <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={event=>{
    event.preventDefault();accept(edit?Number(new FormData(event.currentTarget).get('value')):value);
  }}>
    <span>{name} · Propuesta {value}</span>
    {edit && <input aria-label="Meta aprobada" className="w-24 rounded border border-slate-600 bg-slate-950 px-2 py-1"
      type="number" name="value" defaultValue={value} min={0} max={2147483647} step={1} required />}
    <button disabled={busy}>{edit?'Aceptar modificación':'Aceptar'}</button>
    <button type="button" disabled={busy} onClick={()=>setEdit(!edit)}>{edit?'Volver':'Modificar'}</button>
  </form>;
}
