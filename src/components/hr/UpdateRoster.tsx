import { protectWrite } from './directorySync';
import { retainedDecisions, validBatch } from './rosterSave';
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
  proposals: {line:number; blocked?:string; approvalKey:string; differences:string[]; name:string; action:'hire'|'update'|'reactivate'; previous?:string; manual:boolean;
    parent:string; manager:string; legajo:string|null}[];
  absences: {id:string; label:string; blocked:boolean}[];
};
type Props = { accessToken:string; allowBatch:boolean; beginImport:(label:string, hires:number)=>(ok:boolean)=>void; onApplied:()=>void };
const labels = {hire:'Alta', update:'Modificación', reactivate:'Reactivación'};
const fields = {name:'Nombre y apellido', dni:'DNI', nomina:'Modalidad', legajo:'N.º de legajo', category:'Cargo', status:'Estado'};
const control = 'w-full rounded border border-slate-600 bg-slate-900 p-2 text-white';
const button = 'rounded bg-indigo-600 px-3 py-2 text-white disabled:bg-slate-700';
const blank: BatchRow = {line:2, name:'', dni:'', nomina:'', legajo:'', category:'', supervisor:'', manager:'', status:'ACTIVO', coaching:false};

export function UpdateRoster({ accessToken, allowBatch, beginImport, onApplied }:Props) {
  const [source,setSource] = useState<Source>();
  const [review,setReview] = useState<Review>();
  const [dirty,setDirty] = useState(false);
  const [busy,setBusy] = useState(false);
  const pending = useRef(false);
  const [syncLabel,setSyncLabel] = useState('');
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
    setApproved(old=>old.filter(line=>!lines.includes(line)));
    setExits({}); setShowExits(false); setDirty(true); setMessage('');
  }
  const approvals: Approval[] = (review?.proposals ?? []).filter(p=>approved.includes(p.line))
    .map(({line,action})=>({line,action}));
  if (showExits) for (const [id,item] of Object.entries(exits)) {
    if (item.approved) approvals.push({action:'terminate',id,date:item.date,reason:item.reason});
  }
  const exitCount = approvals.length-approved.length;

  async function process(mode:'manual'|'file'|'review'|'confirm'|'all', file?:File, replacement?:Source) {
    if (pending.current) return;
    const all=mode==='all';
    if (mode==='confirm' && (!review || dirty || !approvals.length)) return;
    pending.current=true; setBusy(true); setMessage('');
    let sending=false;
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
      const send=async (choice?:string, decisions?:Approval[])=>{
        const response=await fetch('/api/hr-import',{
          method:'POST',headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},
          body:JSON.stringify(choice ? {...draft,action:'batch-confirm',choice,approvals:decisions}
            : {...draft,action:'batch-preview'}),
        });
        const result=await response.json();
        if (!response.ok || !result.success) throw new Error(result.message || 'No se pudo procesar la nómina.');
        return result.data;
      };
      let current=review;
      if (!current || dirty || (mode!=='confirm' && !all)) {
        const next:Review=await send();
        if (replacement) {setSource(replacement);setFilter('individual');}
        setApproved(retainedDecisions(review?.proposals??[],next.proposals,approved));
        if (review?.token!==next.token) {setExits({});setShowExits(false);}
        setReview(next); setSelected([]); setDirty(mode==='manual');
        current=next;
      }
      if (!all && mode!=='confirm') return;
      const batch=validBatch(current.proposals);
      const decisions=all ? batch.decisions : approvals;
      if (!decisions.length) {setMessage('No hay operaciones válidas pendientes de guardado. Revisá las filas observadas.');return;}
      const notice=all
        ? '¿Guardar '+batch.label+'? Incluye todas las filas válidas aunque no estén marcadas. Quedan pendientes '+batch.pending+' propuestas. No se aplican bajas.'
        : '¿Guardar únicamente la selección de '+approved.length+' altas o cambios y '+exitCount+' desvinculaciones autorizadas?';
      if (!window.confirm(notice)) return;
      sending=true;
      const hires = decisions.filter(d => d.action === 'hire').length;
      setSyncLabel('Sincronizando ' + decisions.length + ' cambios · ' + hires + ' altas pendientes'
        + (draft.manual ? ' · ' + draft.rows[0].name : ''));
      const token=current.token;
      const finish = beginImport(draft.manual ? draft.rows[0].name : 'Actualización de nómina', hires);
      const saved = await protectWrite(()=>send(token,decisions)).then(value => {
        finish(true);
        return value;
      }, error => { finish(false); throw error; });
      sending=false; setSyncLabel('');
      onApplied();
      const receipt='Guardado confirmado. '+saved.saved+' altas o cambios y '+saved.terminated+' bajas.';
      resetChoices(); setSelected([]);
      if (draft.manual) clear();
      else {
        setDirty(true);
        try {
          const remaining:Review=await send();
          setReview(remaining); setFilter('individual'); setDirty(false);
        } catch {
          setMessage(receipt+' Revalidá para ver los pendientes.');
          return;
        }
      }
      setMessage(receipt);
    } catch (error) {
      setDirty(true);
      setMessage((sending?'Guardado sin confirmar. ':'')+(error instanceof Error ? error.message : 'Volvé a revisar.'));
    } finally {setSyncLabel('');pending.current=false; setBusy(false);}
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
  for (const p of review?.proposals??[]) if (p.blocked) problems.add(p.line);
  const batch=validBatch(review?.proposals??[]);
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
    {busy && <p role="status">{syncLabel || 'Procesando…'}</p>}
    {message && <p role="alert">{message}</p>}
    {source && <>
      <button type="button" className="underline" onClick={clear}>Cerrar y descartar vista previa</button>
      <h4 className="font-semibold">{source.manual?'Nuevo legajo activo':'Actualizar nómina · Sin bajas por defecto'}</h4>
      {dirty && source.manual && <p>Completá los campos y revalidá el alta para aprobarla.</p>}
      {dirty && !source.manual && <p className="text-amber-300">Cambios sin guardar. Al guardar todos se revisan automáticamente. Revalidar solo actualiza la vista previa.</p>}
      {summary && !dirty && <div aria-live="polite">
        <p>{summary.hires} altas · {summary.updates} modificaciones · {summary.reactivations} reactivaciones · {summary.unchanged} sin cambios</p>
        {!source.manual && <p>{summary.departures} ausencias para revisar · {summary.protected} protegidos · {summary.excluded} excluidos</p>}
        <p>{summary.errors.length} errores · {summary.incomplete.length} incompletos</p>
        {summary.errors.filter(e=>!e.line).map(e=><p key={e.message}>{e.message}</p>)}
      </div>}
      {!source.manual && <section className="space-y-2 rounded bg-slate-800 p-3">
        {review && !dirty && <p>{batch.label} disponibles · {batch.pending} propuestas pendientes</p>}
        <button type="button" className={button} disabled={(!dirty && !batch.decisions.length)||exitCount>0}
          onClick={()=>void process('all')}>{dirty?'Revisar y guardar todos los válidos sin bajas':'Guardar todos los válidos sin bajas ('+batch.decisions.length+')'}</button>
        <p>Incluye también las filas sin marcar. Cada DNI conserva su historial. Excluye los conflictos y las bajas.</p>
      </section>}
      {!source.manual && review && !dirty && <>
        <p>Podés guardar todos los válidos juntos. Para excluir personas, marcá únicamente las filas o grupos que querés guardar y usá Guardar selección. Las ausencias quedan activas.</p>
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
            {!dirty && proposal && !proposal.blocked && !issues.length && <label className="ml-3"><input type="checkbox" disabled={!!issues.length}
              checked={approved.includes(line)} onChange={e=>setApproved(e.target.checked?[...approved,line]:approved.filter(l=>l!==line))}/>
              Aprobar {labels[proposal.action]}</label>}
            {!dirty && proposal?.blocked && !issues.length && <p className="text-amber-300">{proposal.blocked}</p>}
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
      {message && <p className="font-semibold text-amber-200">{message}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" className={button} onClick={()=>void process('review')}>Revalidar vista previa</button>
        <button type="button" className={button} disabled={dirty||!approvals.length} onClick={()=>void process('confirm')}>
          Guardar selección · {approved.length} altas o cambios · {exitCount} bajas
        </button>
      </div>
    </>}
  </fieldset>;
}
