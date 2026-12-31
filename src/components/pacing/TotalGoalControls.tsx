import { useState } from 'react';
import { useAuth } from '../../auth/AuthProvider';
import type { Report } from './PacingDashboard';

export type TotalGoalRevision = { id: string; team_id: string | null; kind: 'proposal'|'approval'|'direction'|'manager'; value: number; proposal_id: string | null };

export function effectiveTeamTotalGoal(rows: readonly TotalGoalRevision[], teamId: string) {
  const team = rows.filter(row => row.team_id === teamId);
  const latest = team.filter(row => row.kind === 'manager' || row.kind === 'approval')
    .reduce<TotalGoalRevision | undefined>((current, row) =>
      !current || BigInt(row.id) > BigInt(current.id) ? row : current, undefined);
  return team.find(row => row.kind === 'direction')?.value ?? latest?.value ?? null;
}

export function TotalGoalControls({ report, onSaved }: { report: Report; onSaved: () => void }) {
  const { user, session } = useAuth();
  const token = session?.access_token;
  const key = report.period.id;
  const director = user?.role === 'admin' || user?.role === 'direccion';
  const manager = user?.role === 'gerente';
  const supervisor = user?.role === 'supervisor';
  const [open,setOpen] = useState(true);
  const [action,setAction] = useState('company');
  const [message,setMessage] = useState('');
  const [busy,setBusy] = useState(false);

  if (!key || !token || !(director || manager || supervisor)) return null;
  const teams = report.teams.filter(team=>team.id!=='exception');
  const rows = report.totalGoals;
  const match = (team:string|null,kind:TotalGoalRevision['kind']) => rows?.find(row=>row.team_id===team && row.kind===kind);
  const editable = report.period.open;
  const field='w-auto rounded border border-slate-600 bg-slate-950 px-2 py-1';
  async function post(payload:object) {
    if (busy) return;
    setBusy(true);
    try {
      const response=await fetch('/api/commercial-goals',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(payload)});
      const data=await response.json();
      if(!response.ok) throw new Error(data.message);
      setMessage('Guardado.');
      onSaved();
    } catch(error) {
      setMessage(error instanceof Error?error.message:'No se pudo guardar.');
    } finally {setBusy(false);}
  }
  const save = (team:string|null,kind:TotalGoalRevision['kind'],value:number) => post({
    view:'total',periodId:key,teamId:team,kind,value,expectedRevision:match(team,kind)?.id??null,
    proposalId:kind==='approval'?match(team,'proposal')?.id??null:null,
  });
  return <>
    <details open={open} onToggle={e=>setOpen(e.currentTarget.open)} className="rounded-xl border border-slate-700 bg-slate-900 p-4">
      <summary className="cursor-pointer font-semibold">{editable ? 'Configurar objetivo total' : 'Metas totales del período'}</summary>
      {director && editable && <label className="mt-2 flex gap-2">Acción <select className={field} value={action} onChange={e=>setAction(e.target.value)}>
        <option value="company">Meta de empresa</option><option value="team">Meta de equipo</option>
      </select></label>}
      {!rows || !editable ? <p className="mt-2 text-sm text-slate-300">Edición de metas totales no disponible para este período.</p>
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
