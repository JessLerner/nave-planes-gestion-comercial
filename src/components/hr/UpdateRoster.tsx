import React, { useRef, useState } from 'react';
import type { BatchRow, BatchSummary } from '../../../api/lib/roster-batch-plan';
import type { Approval } from '../../../api/lib/roster-approval';
import { parseRosterWorkbook } from './parseRosterWorkbook';

type Source = { rows: BatchRow[]; fileHash: string; manual: boolean };
type Review = {
  references: import('../../../api/lib/roster-groups').ReferenceGroup[];
  groups: {text:string;lines:number[]}[];
  summary: BatchSummary; token: string; categories: string[];
  options: {value:string; label:string; manager:boolean}[];
  proposals: {line:number; differences:string[]; name:string; action:'hire'|'update'|'reactivate'; previous?:string; manual:boolean;
    parent:string; manager:string; legajo:string|null}[];
  absences: {id:string; label:string; blocked:boolean}[];
};
type Props = { accessToken:string; allowBatch:boolean; onApplied:()=>void };
const labels = {hire:'Alta', update:'Modificación', reactivate:'Reactivación'};
const fields = {name:'Nombre y apellido', dni:'DNI', nomina:'Modalidad', legajo:'N.º de legajo', category:'Cargo', status:'Estado'};
const control = 'w-full rounded border border-slate-600 bg-slate-900 p-2 text-white';
const button = 'rounded bg-indigo-600 px-3 py-2 text-white disabled:bg-slate-700';
const blank: BatchRow = {line:2, name:'', dni:'', nomina:'', legajo:'', category:'', supervisor:'', manager:'', status:'ACTIVO', coaching:false};

export function UpdateRoster({ accessToken, allowBatch, onApplied }:Props) {
  const [source,setSource] = useState<Source>();
  const [review,setReview] = useState<Review>();
  const [dirty,setDirty] = useState(false);
  const [busy,setBusy] = useState(false);
  const pending = useRef(false);
  const [message,setMessage] = useState('');
  const [filter,setFilter] = useState<'individual'|'pending'|'errors'|'all'>('individual');
  const [selected,setSelected] = useState<number[]>([]);
  const [approved,setApproved] = useState<number[]>([]);
  const [exits,setExits] = useState<Record<string,{date:string; reason:string; approved:boolean}>>({});
  const [showExits,setShowExits] = useState(false);

  function resetChoices() {
    setApproved([]); setExits({}); setShowExits(false);
  }
  function clear() {
    setFilter('individual'); resetChoices(); setSelected([]); setSource(undefined); setReview(undefined); setMessage(''); setDirty(false);
  }
  function edit(lines:number[], patch:Partial<BatchRow>) {
    if (!source) return;
    setSource({...source, rows:source.rows.map(r=>{
      if (!lines.includes(r.line)) return r;
      const next={...r,...patch};
      if ('legajo' in patch || 'nomina' in patch) {
        next.coaching=[next.legajo,next.nomina].some(v=>v.trim().toUpperCase()==='COACHING');
      }
      return next;
    })});
    setDirty(true); resetChoices(); setMessage('');
  }
  const approvals: Approval[] = (review?.proposals ?? []).filter(p=>approved.includes(p.line))
    .map(({line,action})=>({line,action}));
  if (showExits) for (const [id,item] of Object.entries(exits)) {
    if (item.approved) approvals.push({action:'terminate',id,date:item.date,reason:item.reason});
  }
  const exitCount = approvals.length-approved.length;

  async function process(mode:'manual'|'file'|'review'|'confirm', file?:File, replacement?:Source) {
    if (pending.current) return;
    const confirm = mode==='confirm';
    if (confirm && (!review || dirty || !approvals.length || !window.confirm(
      '¿Aplicar ' + approved.length + ' altas o cambios y ' + exitCount + ' desvinculaciones autorizadas?'))) return;
    pending.current=true; setBusy(true); setMessage('');
    try {
      let draft=replacement ?? source;
      if (mode==='file' || mode==='manual') {
        clear();
        const bytes=file ? await file.arrayBuffer() : new TextEncoder().encode(crypto.randomUUID());
        const rows=file ? parseRosterWorkbook(bytes as ArrayBuffer,true).reviewRows.map(row=>
          row.nomina==='CONTRATO 450' && row.legajo.toUpperCase()==='CONTRATO 450' ? {...row,legajo:''} : row
        ) : [blank];
        const digest=await crypto.subtle.digest('SHA-256',bytes);
        draft={manual:mode==='manual',rows,fileHash:Array.from(new Uint8Array(digest),x=>x.toString(16).padStart(2,'0')).join('')};
        setSource(draft);
      }
      if (!draft) return;
      const response=await fetch('/api/hr-import',{
        method:'POST',headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},
        body:JSON.stringify(confirm ? {...draft,action:'batch-confirm',choice:review!.token,approvals}
          : {...draft,action:'batch-preview'}),
      });
      const result=await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || 'No se pudo procesar la nómina.');
      if (confirm) {
        clear(); setMessage('Operaciones aprobadas aplicadas.'); onApplied();
      } else {
        if (replacement) {setSource(replacement);setFilter('individual');}
        setReview(result.data); resetChoices(); setSelected([]); setDirty(mode==='manual');
      }
    } catch (error) {
      setDirty(true); resetChoices(); setMessage(error instanceof Error ? error.message : 'Volvé a revisar.');
    } finally {pending.current=false; setBusy(false);}
  }

  function selector(field:'manager'|'supervisor',lines:number[],value='') {
    const title=field==='manager'?'Gerencia':'Responsable / supervisión';
    return <label className="min-w-0">{title}
      <select className={control} value={value} disabled={!lines.length} onChange={e=>edit(lines,{[field]:e.target.value})}>
        <option value="">{value?'Quitar referencia':'Elegir Legajo'}</option>
        {value && !value.startsWith('@') && !value.startsWith('#') && <option value={value}>{value}</option>}
        {review?.options.filter(o=>field!=='manager'||o.manager).map(o=><option key={o.value} value={o.value}>{o.label}</option>)}
        {!source?.manual && review?.proposals.filter(p=>p.action!=='update').map(p=>
          <option key={p.line} value={'#'+p.line}>Fila {p.line} · {source?.rows.find(r=>r.line===p.line)?.name}</option>)}
      </select>
    </label>;
  }
  const summary=review?.summary;
  const problems=new Set([...(summary?.errors??[]),...(summary?.incomplete??[])].map(i=>i.line));
  const pendingRows=new Set(review?.proposals.map(p=>p.line));
  const groupedLines=new Set(review?.groups.flatMap(g=>g.lines));
  const referenceLines=new Set(review?.references.flatMap(g=>g.lines));
  function members(lines:number[], showChanges=false) {
    return <details><summary>Ver personas incluidas ({lines.length})</summary>
      <ul>{source?.rows.filter(row=>lines.includes(row.line)).map(row=>
        <li key={row.line}>Fila {row.line} · {row.name}
          {showChanges && ' · '+review?.proposals.find(p=>p.line===row.line)?.differences.join(' · ')}
        </li>)}</ul></details>;
  }
  function resolveGroup(group:Review['references'][number]) {
    if (!source || dirty || pending.current) return;
    if (approvals.length && !window.confirm('Al corregir se borrarán las aprobaciones anteriores. ¿Continuar?')) return;
    const rows=source.rows.map(row=>group.lines.includes(row.line)?{...row,[group.field]:group.target}:row);
    void process('review',undefined,{...source,rows});
  }
  return <fieldset className="min-w-0 space-y-3 rounded border border-slate-700 p-3 text-sm" disabled={busy}>
    <legend>Legajos · Administración</legend>
    {!source && <div className="flex flex-wrap items-center gap-3">
      <button className={button} type="button" onClick={()=>void process('manual')}>Nuevo legajo</button>
      {allowBatch && <label>Actualizar nómina sin bajas · Excel completo <input type="file" accept=".xlsx,.xls"
        onChange={e=>{const file=e.target.files?.[0]; if(file) void process('file',file);}} /></label>}
    </div>}
    {busy && <p role="status">Procesando…</p>}
    {message && <p role="alert">{message}</p>}
    {source && <>
      <button type="button" className="underline" onClick={clear}>Cerrar y descartar vista previa</button>
      <h4 className="font-semibold">{source.manual?'Nuevo legajo activo':'Actualizar nómina · Sin bajas por defecto'}</h4>
      {dirty && <p className="text-amber-300">Revalidá para aprobar. Cada edición borra las aprobaciones.</p>}
      {summary && !dirty && <div aria-live="polite">
        <p>{summary.hires} altas · {summary.updates} modificaciones · {summary.reactivations} reactivaciones · {summary.unchanged} sin cambios</p>
        {!source.manual && <p>{summary.departures} ausencias para revisar · {summary.protected} protegidos · {summary.excluded} excluidos</p>}
        <p>{summary.errors.length} errores · {summary.incomplete.length} incompletos</p>
        {summary.errors.filter(e=>!e.line).map(e=><p key={e.message}>{e.message}</p>)}
      </div>}
      {!source.manual && review && !dirty && <>
        <p>1. Corregí referencias. 2. Revisá los grupos y los casos individuales. 3. Confirmá al pie. Las ausencias quedan activas.</p>
        {review.references.map(group=><section key={group.field+group.text} className="space-y-2 rounded border border-amber-700 p-3">
          <h5 className="font-semibold">{group.field==='manager'?'Gerencia':'Supervisión'} · {group.lines.length} personas</h5>
          <p>En Excel figura «{group.text}». ¿Corresponde a {group.label} para todo el grupo?</p>
          {members(group.lines)}
          <button type="button" className={button} onClick={()=>resolveGroup(group)}>Sí, corregir y recalcular ({group.lines.length})</button>
          <p>Solo modifica la vista previa. Para corregir por fila, elegí “Todos los cambios y pendientes”.</p>
        </section>)}
        {review.groups.length>0 && <h5 className="font-semibold">{groupedLines.size} modificaciones en {review.groups.length} grupos. Para elegir personas por separado, usá “Todos los cambios y pendientes”.</h5>}
        {review.groups.map(group=>{
          const all=group.lines.every(l=>approved.includes(l));
          return <section key={group.lines.join('-')} className="space-y-2 rounded border border-indigo-600 p-3">
            <h5>{group.text}</h5>
            {members(group.lines,true)}
            <button type="button" className={button} onClick={()=>setApproved(all
              ? approved.filter(l=>!group.lines.includes(l)) : [...new Set([...approved,...group.lines])])}>
              {all?'Quitar aprobación de':'Aprobar grupo de'} {group.lines.length} personas
            </button>
          </section>;
        })}
        <label>Mostrar <select className="rounded bg-slate-900 p-2" value={filter}
          onChange={e=>setFilter(e.target.value as typeof filter)}>
          <option value="individual">Solo casos individuales</option>
          <option value="pending">Todos los cambios y pendientes</option>
          <option value="errors">Solo filas a corregir ({problems.size})</option>
          <option value="all">Todas las filas</option>
        </select></label>
      </>}
      {!source.manual && <div className="grid gap-2 md:grid-cols-3">
        <p>Corregir {selected.length} filas marcadas. Esta selección no aprueba cambios.</p>
        {selector('supervisor',selected)}{selector('manager',selected)}
      </div>}
      <datalist id="roster-categories">{review?.categories.map(c=><option key={c}>{c}</option>)}</datalist>
      <div className="max-h-[56vh] space-y-2 overflow-auto">
        {source.rows.map(row=>{
          const line=row.line;
          if (!source.manual && !dirty && filter==='individual' &&
              (groupedLines.has(line) || (referenceLines.has(line) && !summary?.errors.some(e=>e.line===line)))) return null;
          if (!source.manual && !dirty && filter!=='all' && !problems.has(line) &&
              (filter==='errors'||!pendingRows.has(line))) return null;
          const proposal=review?.proposals.find(p=>p.line===line);
          const issues=dirty||!summary?[]:[...summary.errors,...summary.incomplete].filter(e=>e.line===line);
          return <article key={line} className="rounded border border-slate-700 p-2">
            {!source.manual && <label><input type="checkbox" checked={selected.includes(line)}
              onChange={e=>setSelected(e.target.checked?[...selected,line]:selected.filter(l=>l!==line))}/> Corregir fila {line} · </label>}
            <strong>{(!dirty && proposal?.name) || row.name}</strong>
            {!dirty && proposal && !issues.length && <label className="ml-3"><input type="checkbox" disabled={!!issues.length}
              checked={approved.includes(line)} onChange={e=>setApproved(e.target.checked?[...approved,line]:approved.filter(l=>l!==line))}/>
              Aprobar {labels[proposal.action]}</label>}
            {issues.map(issue=><p className="text-amber-300" key={issue.message}>{issue.message}</p>)}
            {!dirty && proposal && !issues.length && <>
              {proposal.differences.map(d=><p className="text-indigo-200" key={d}>{d}</p>)}
              <p>Propuesta · {row.nomina} · {proposal.legajo||'Sin número'} · {row.category} · Responsable {proposal.parent} · Gerencia {proposal.manager} {proposal.manual?'(manual)':''}</p>
            </>}
            <details open={source.manual || undefined}><summary>Revisar y editar datos</summary>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {(Object.keys(fields) as (keyof typeof fields)[]).map(k=><label key={k}>{fields[k]}
                  <input className={control} value={row[k]} maxLength={300} list={k==='category'?'roster-categories':undefined}
                    onChange={e=>edit([line],{[k]:e.target.value})}/></label>)}
                {selector('supervisor',[line],row.supervisor)}{selector('manager',[line],row.manager)}
              </div>
            </details>
          </article>;
        })}
      </div>
      {review && !dirty && review.absences.length>0 && <>
        <label><input type="checkbox" checked={showExits} onChange={e=>{setShowExits(e.target.checked);setExits({});}}/>
          Revisar ausencias y autorizar desvinculaciones individuales</label>
        {showExits && <div className="space-y-2">
          {!!summary?.errors.length && <p>Resolvé los errores antes de autorizar bajas.</p>}
          {review.absences.map(m=>{
            const item=exits[m.id]??{date:'',reason:'',approved:false};
            const change=(patch:Partial<typeof item>)=>setExits({...exits,[m.id]:{...item,approved:false,...patch}});
            return <fieldset key={m.id} className="grid gap-2 sm:grid-cols-3" disabled={m.blocked||!!summary?.errors.length}>
              <legend>{m.label} {m.blocked?'· Revisar cuenta, aviso o identidad':''}</legend>
              <label>Fecha efectiva<input className={control} type="date" value={item.date} onChange={e=>change({date:e.target.value})}/></label>
              <label>Motivo<input className={control} maxLength={2000} value={item.reason} onChange={e=>change({reason:e.target.value})}/></label>
              <label><input type="checkbox" checked={item.approved} disabled={!item.date||!item.reason.trim()}
                onChange={e=>change({approved:e.target.checked})}/> Autorizar desvinculación de {m.label}</label>
            </fieldset>;
          })}
        </div>}
      </>}
      <div className="flex flex-wrap gap-3">
        <button type="button" className={button} onClick={()=>void process('review')}>Revalidar vista previa</button>
        <button type="button" className={button} disabled={dirty||!approvals.length} onClick={()=>void process('confirm')}>
          Confirmar solo aprobados · {approved.length} altas o cambios · {exitCount} bajas
        </button>
      </div>
    </>}
  </fieldset>;
}
