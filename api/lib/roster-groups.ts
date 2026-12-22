import type { BatchMember, BatchRow } from './roster-batch-plan';
import type { Role } from './roster-preview';

const words = (name: string) => name.normalize('NFD').replace(/\p{M}/gu,'').toUpperCase()
  .split(/[^A-Z0-9]+/).filter(Boolean);
const parts = (name:string) => new Set(words(name).filter(w => w.length>1 && !['DE','LA','DEL','LOS','LAS'].includes(w)));

// Only preserve the existing spelling for a known DNI. Never use tokens to merge identities.
export function preserveName(original:string, incoming:string) {
  const full=words(original);
  const partial=words(incoming);
  if (full.join(' ')===partial.join(' ')) return original;
  if (parts(incoming).size<2 || partial.length>full.length) return incoming;
  for (const token of partial) {
    const index=full.indexOf(token);
    if (index<0) return incoming;
    full.splice(index,1);
  }
  return original;
}

export type ReferenceGroup = {
  field:'manager'|'supervisor'; text:string; target:string; label:string; lines:number[];
};
export function referenceGroups(rows:BatchRow[], members:BatchMember[], roles:Role[],
  unresolved: {field:ReferenceGroup['field'];row:BatchRow}[]) {
  const groups=new Map<string,ReferenceGroup>();
  const identity=(v?:string|null)=>v?.replace(/[.\s]/g,'');
  const pool=members.filter(m=>m.active && !m.incomplete && m.dni);
  for (const {field,row} of unresolved) {
    const normalized=words(row[field]).join(' ');
    const suffix=normalized.match(/ (?:NP )?LEG(?:AJO)? (\d+)$/);
    if (!suffix && /\d/.test(normalized)) continue;
    const text=suffix ? normalized.slice(0,suffix.index) : normalized;
    const tokens=parts(text);
    if (tokens.size<2) continue;
    const candidates=pool.filter(m=>{
      const role=roles.find(r=>r.id===m.role);
      if (!role || (field==='manager' ? !['gerente','admin','direccion'].includes(role.mapping) : role.mapping!=='supervisor')) return false;
      const matching=[...parts(m.name)].filter(word=>tokens.has(word));
      return matching.length>=2 && matching.length>=tokens.size-1;
    });
    if (candidates.length!==1) continue;
    const m=candidates[0];
    const target=rows.filter(r=>identity(r.dni)===identity(m.dni));
    if (target.length!==1 || target[0].line===row.line || !identity(m.dni) ||
        members.filter(x=>identity(x.dni)===identity(m.dni)).length!==1 ||
        [...parts(m.name)].filter(w=>parts(target[0].name).has(w)).length<2) continue;
    if (suffix && (members.some(x=>x.id!==m.id && x.legajo===suffix[1]) ||
      rows.some(x=>x!==target[0] && x.legajo===suffix[1]))) continue;
    const key=JSON.stringify([field,text,m.id]);
    const group=groups.get(key) ?? {field,text,target:'@'+m.id,
      label:[m.name,m.legajo && 'Legajo '+m.legajo,'fila '+target[0].line].filter(Boolean).join(' · '),lines:[] as number[]};
    group.lines.push(row.line);
    groups.set(key,group);
  }
  return [...groups.values()];
}
