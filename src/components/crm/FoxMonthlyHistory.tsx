import { useEffect, useState } from 'react';

type Month = {month:string; period_start:string; period_end:string; extracted_at:string; imported_at:string; total_leads:number; sin_gestion:number; con_gestion:number; abiertos:number; cerrados:number; vendidos:number};
type Counts = Pick<Month,'total_leads'|'sin_gestion'|'con_gestion'|'abiertos'|'cerrados'|'vendidos'>;
type Seller = Counts & {month:string; seller_id:string | null; team_id:string | null; seller_name:string};
type Team = Counts & {month:string; team_id:string | null; team_name:string; supervisor_staff_id:string | null; supervisor_name:string | null; manager_staff_id:string | null; manager_name:string | null};

const countKeys = ['total_leads','sin_gestion','con_gestion','abiertos','cerrados','vendidos'] as const;
function byResponsible(rows:Team[], kind:'manager'|'supervisor') {
  const grouped = new Map<string,Counts & {name:string}>();
  for (const row of rows) {
    const id = kind === 'manager' ? row.manager_staff_id : row.supervisor_staff_id;
    const name = (kind === 'manager' ? row.manager_name : row.supervisor_name) || 'Sin asignar';
    const item = grouped.get(id || '__none__') || {name,total_leads:0,sin_gestion:0,con_gestion:0,abiertos:0,cerrados:0,vendidos:0};
    for (const key of countKeys) item[key] += Number(row[key]);
    grouped.set(id || '__none__',item);
  }
  return [...grouped.entries()];
}

export function FoxMonthlyHistory({accessToken,teamId}:{accessToken:string | undefined; teamId:string}) {
  const [selectedMonth,setSelectedMonth] = useState('');
  const [available,setMonths] = useState<Month[]>([]);
  const [sellers,setSellers] = useState<Seller[]>([]);
  const [teams,setTeams] = useState<Team[]>([]);
  const [message,setMessage] = useState('Cargando historial…');
  useEffect(() => {
    if (!accessToken) { setMonths([]); setMessage('Iniciá sesión para consultar el historial.'); return; }
    const controller = new AbortController();
    setMonths([]); setSellers([]); setTeams([]); setMessage('Cargando historial…');
    const query = teamId !== 'all' ? `?teamId=${encodeURIComponent(teamId)}` : '';
    void fetch(`/api/fox-monthly-history${query}`,{headers:{Authorization:`Bearer ${accessToken}`},signal:controller.signal})
      .then(async response => {
        const body = await response.json() as {success?:boolean; ready?:boolean; months?:Month[]; bySeller?:Seller[]; byTeam?:Team[]; message?:string};
        if (!response.ok || !body.success) throw new Error(body.message || 'No se pudo consultar el historial.');
        setMonths(body.months || []);
        setSellers(body.bySeller || []); setTeams(body.byTeam || []);
        setMessage(body.ready && body.months?.length ? '' : body.message || 'No hay historial oficial disponible para este alcance.');
      })
      .catch(error => { if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : 'No se pudo consultar el historial.'); });
    return () => controller.abort();
  },[accessToken,teamId]);
  const selected = selectedMonth || available[0]?.month || '';
  const months = available.filter(row => row.month === selected);
  const fmt = (value:number) => Number(value).toLocaleString('es-AR');
  return <section className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900 p-4">
    <h3 className="text-sm font-bold text-white">Historial mensual Fox</h3>
    <p className="mt-1 text-xs text-slate-400">Último corte oficial del mes seleccionado según tu alcance.</p>
    {available.length > 0 && <label className="mt-3 block text-sm text-slate-300">Mes
      <input type="month" value={selected} onChange={e=>setSelectedMonth(e.target.value)} className="ml-2 rounded bg-slate-950 p-2" />
    </label>}
    {!message && !months.length && <p role="status" className="text-sm text-slate-300">Sin corte oficial para este mes y alcance.</p>}
    {message && <p role="status" className="mt-4 text-sm text-slate-400">{message}</p>}
    {months.length > 0 && <table className="mt-4 w-full text-left text-xs text-slate-200"><thead><tr><th>Mes</th><th>Cartera</th><th>Sin gestión</th><th>Con gestión</th><th>Abiertos</th><th>Cerrados</th><th>Vendidos</th></tr></thead><tbody>{months.map(m=><tr key={m.month} className="border-t border-slate-800"><td className="py-3">{m.month}</td><td>{fmt(m.total_leads)}</td><td>{fmt(m.sin_gestion)}</td><td>{fmt(m.con_gestion)}</td><td>{fmt(m.abiertos)}</td><td>{fmt(m.cerrados)}</td><td>{fmt(m.vendidos)}</td></tr>)}</tbody></table>}
    {months.map(m => {
      const monthlyTeams=teams.filter(t=>t.month===m.month), monthlySellers=sellers.filter(s=>s.month===m.month);
      const sections = [
        {title:'Gerencias',rows:byResponsible(monthlyTeams,'manager').map(([id,row])=>({id,name:row.name,counts:row}))},
        {title:'Supervisiones',rows:byResponsible(monthlyTeams,'supervisor').map(([id,row])=>({id,name:row.name,counts:row}))},
        {title:'Equipos',rows:monthlyTeams.map((row,index)=>({id:`${row.team_id || 'none'}-${index}`,name:row.team_name,counts:row}))},
        {title:'Vendedores',rows:monthlySellers.map((row,index)=>({id:`${row.seller_id || 'none'}-${row.team_id || 'none'}-${index}`,name:row.seller_name,counts:row}))},
      ];
      return <details key={m.month} className="mt-4 border-t border-slate-800 pt-3 text-xs text-slate-200"><summary className="cursor-pointer font-semibold">Detalle de {m.month}</summary>
        {sections.map(section=><div key={section.title} className="mt-4"><h4 className="font-semibold">{section.title}</h4><table className="mt-2 w-full text-left"><thead><tr><th>Recurso</th><th>Cartera</th><th>Sin gestión</th><th>Con gestión</th><th>Abiertos</th><th>Cerrados</th><th>Vendidos</th></tr></thead><tbody>{section.rows.map(row=><tr key={row.id} className="border-t border-slate-800"><td className="py-2">{row.name}</td>{countKeys.map(key=><td key={key}>{fmt(row.counts[key])}</td>)}</tr>)}</tbody></table></div>)}
      </details>;
    })}
  </section>;
}
