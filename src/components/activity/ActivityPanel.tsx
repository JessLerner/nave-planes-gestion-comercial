import React, { useEffect, useState } from 'react';
import { canViewActivity, type ActivityChange } from '../../types/activity';
import { descriptions, moduleNames, pageSize, roleNames, stateNames,
  type ActivityPage, type ActivityQuery, type Option } from '../../types/activity-view';

type Props = {
  role:string;
  // Use the authenticated session client. Change identityKey on scope/session changes.
  identityKey:string;
  load:(query:ActivityQuery,signal:AbortSignal)=>Promise<ActivityPage>;
};
const initial:ActivityQuery = {view:'events',page:1};
const date = (value:string|null)=>value ? new Date(value).toLocaleString('es-AR') : '—';
const options = (labels:Record<string,string>)=>Object.entries(labels).map(([id,name])=>({id,name}));
const colors = {online:'bg-emerald-50 text-emerald-800',idle:'bg-amber-50 text-amber-900',offline:'bg-slate-100 text-slate-600'};
const fields = {active:'Activo',role:'Rol',status:'Estado',teamId:'Equipo',supervisorStaffId:'Supervisor',price:'Precio'};
function duration(start:string|null,end:string) {
  if (!start) return '—';
  const minutes = Math.max(0,Math.floor((Date.parse(end)-Date.parse(start))/60000));
  return minutes<1?'< 1 min':minutes<60?minutes+' min':Math.floor(minutes/60)+' h '+minutes%60+' min';
}
function boundary(day:string,exclusive:boolean) {
  if (!day) return undefined;
  const d = new Date(day+'T00:00:00');
  if (exclusive) d.setDate(d.getDate()+1);
  return d.toISOString();
}
function Change({change}:{change:ActivityChange}) {
  const format = (v:ActivityChange['before'])=>v===null?'—':typeof v==='boolean'?(v?'Sí':'No'):String(v);
  return <div className="break-all text-xs text-slate-500">{fields[change.field]} · {format(change.before)} → {format(change.after)}</div>;
}
const button = 'rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold hover:bg-slate-100 disabled:opacity-50';
const control = 'block w-full mt-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-normal text-slate-800';
export function ActivityPanel(props:Props) {
  return canViewActivity(props.role) ? <Dashboard key={props.identityKey+':'+props.role} {...props}/> : null;
}

function Dashboard({load}:Props) {
  const [q,setQuery] = useState(initial);
  const [days,setDays] = useState({from:'',until:''});
  const [search,setSearch] = useState('');
  const [refresh,setRefresh] = useState(0);
  const [result,setResult] = useState<{query:ActivityQuery; data:ActivityPage}>();
  const [error,setError] = useState(false);
  const [busy,setBusy] = useState(false);
  const general = q.view==='events';
  const invalid = !!days.from && !!days.until && days.from>days.until;
  const data = result?.query===q ? result.data : undefined;
  useEffect(()=>{
    if (!general || search===(q.search??'')) return;
    const id = window.setTimeout(()=>setQuery(prev=>({...prev,page:1,search:search||undefined})),350);
    return ()=>window.clearTimeout(id);
  },[search,general,q.search]);
  useEffect(()=>{
    if (invalid) return;
    const controller = new AbortController();
    const {signal} = controller;
    let pending = false;
    async function update() {
      if (pending || document.hidden) return;
      pending = true;
      setBusy(true);
      setError(false);
      try {
        const response = await load(q,signal);
        if (!signal.aborted) setResult({query:q,data:response});
      } catch {
        if (!signal.aborted) {setResult(undefined);setError(true);}
      } finally {
        pending = false;
        if (!signal.aborted) setBusy(false);
      }
    }
    void update();
    const id = window.setInterval(update,general?60000:30000);
    document.addEventListener('visibilitychange',update);
    return ()=>{controller.abort();window.clearInterval(id);document.removeEventListener('visibilitychange',update);};
  },[load,q,refresh,invalid]);

  function reset(view:ActivityQuery['view']) {
    setDays({from:'',until:''});setSearch('');setQuery({view,page:1});
  }
  function select(key:keyof ActivityQuery,title:string,items:Option[]) {
    return <label>{title}<select className={control} value={q[key]??''}
      onChange={e=>setQuery({...q,page:1,[key]:e.target.value||undefined})}>
      <option value="">Todos</option>
      {items.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}
    </select></label>;
  }
  const lists = result?.data.options;
  const pages = Math.max(1,Math.ceil((data?.total??0)/pageSize));
  return <section className="space-y-5 text-slate-800">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-2xl font-bold tracking-tight">Actividad y Auditoría</h1>
        <p className="text-xs text-slate-500" aria-live="polite">{busy&&!invalid?'Actualizando…':data?'Última actualización · '+date(data.timestamp):''}</p></div>
      <button type="button" className={button} disabled={busy||invalid} onClick={()=>setRefresh(n=>n+1)}>Actualizar</button>
    </header>
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {(['online','idle','offline','events'] as const).map(k=><div key={k} className={'rounded-2xl p-4 '+(k==='events'?'bg-indigo-50 text-indigo-900':colors[k])}>
        <span className="text-sm font-semibold">{k==='events'?'Movimientos':stateNames[k]}</span>
        <div className="text-2xl font-bold tabular-nums">{data?.counts[k]??'—'}</div>
      </div>)}
    </div>
    <nav className="flex flex-wrap gap-2" aria-label="Vistas de auditoría">
      {(['events','presence'] as const).map(v=><button key={v} type="button" aria-pressed={q.view===v}
        className={button+' aria-pressed:bg-indigo-600 aria-pressed:text-white'} onClick={()=>reset(v)}>
        {v==='events'?'Actividad general':'Usuarios conectados'}</button>)}
    </nav>
    <div className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-xs font-semibold sm:grid-cols-2 xl:grid-cols-4">
      {general?<><label>Buscar<input className={control} type="search" maxLength={100} value={search} placeholder="Nombre, acción o módulo" onChange={e=>setSearch(e.target.value)}/></label>
        {(['from','until'] as const).map(k=><label key={k}>{k==='from'?'Desde':'Hasta'}
          <input type="date" className={control} value={days[k]} onChange={e=>{
            setDays({...days,[k]:e.target.value});
            setQuery({...q,page:1,[k]:boundary(e.target.value,k==='until')});
          }}/></label>)}
        {select('userId','Usuario',lists?.users??[])}
        {select('module','Módulo',options(moduleNames))}
        {select('action','Acción',options(descriptions))}
      </>:select('state','Estado',options(stateNames))}
      {select('role','Rol',options(roleNames).filter(o=>general||o.id!=='system'))}
      {select('managerStaffId','Gerencia',lists?.managers??[])}
      {select('teamId','Equipo',lists?.teams??[])}
      <button type="button" className={button+' self-end'} onClick={()=>reset(q.view)}>Limpiar filtros</button>
    </div>
    {invalid?<p role="alert">Revisá el período seleccionado.</p>:error?<p role="alert">No se pudo consultar la actividad. Verificá tu acceso y volvé a actualizar.</p>:data&&<>
      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        <table className="w-full text-left text-sm">
          <thead className="bg-slate-50 text-xs text-slate-600"><tr>
            {(general?['Fecha y hora','Responsable','Módulo','Movimiento','Gerencia / Equipo','Resultado']:
              ['Usuario','Gerencia / Equipo','Estado','Inicio de sesión','Duración','Última actividad','Desconexión']).map(h=><th key={h} className="whitespace-nowrap p-4">{h}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-slate-100 [&_td]:p-4">
            {general?data.events.map((e,i)=><tr key={i}>
              <td>{date(e.occurredAt)}</td><td>{e.name}<div className="text-xs">{e.role&&roleNames[e.role]}</div></td>
              <td>{moduleNames[e.module]}</td><td>{descriptions[e.action]}
                {e.changes?.map((change,j)=><Change key={j} change={change}/>)}</td>
              <td>{[e.manager,e.team].filter(Boolean).join(' / ')||'—'}</td>
              <td>{e.result==='success'?'Confirmado':e.result==='failure'?'Fallido':'—'}</td>
            </tr>):data.people.map(p=><tr key={p.userId}>
              <td>{p.name}<div className="text-xs">{roleNames[p.role]}</div></td>
              <td>{[p.manager,p.team].filter(Boolean).join(' / ')||'—'}</td>
              <td><span className={'whitespace-nowrap rounded-full px-3 py-1 '+colors[p.state]}>{stateNames[p.state]}</span></td>
              <td>{date(p.startedAt)}</td><td>{duration(p.startedAt,p.disconnectedAt??data.timestamp)}</td>
              <td>{date(p.lastActivityAt)}<div>{duration(p.lastActivityAt,data.timestamp)}</div></td>
              <td>{date(p.disconnectedAt)}<div>{p.disconnectedAt&&duration(p.disconnectedAt,data.timestamp)}</div></td>
            </tr>)}
          </tbody>
        </table>
        {!data.total&&<p className="p-6 text-center text-slate-500">Sin resultados para estos filtros.</p>}
      </div>
      <footer className="flex flex-wrap items-center justify-end gap-3 text-sm">
        <span>{data.total} resultados · Página {q.page} de {pages}</span>
        <button type="button" className={button} disabled={q.page===1} onClick={()=>setQuery({...q,page:q.page-1})}>Anterior</button>
        <button type="button" className={button} disabled={q.page>=pages} onClick={()=>setQuery({...q,page:q.page+1})}>Siguiente</button>
      </footer>
    </>}
  </section>;
}
