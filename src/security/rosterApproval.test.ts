import { retainedDecisions, validBatch } from '../components/hr/rosterSave';
import test from 'node:test';
import assert from 'node:assert/strict';
import { planRosterBatch, type BatchMember, type BatchRow } from '../../api/lib/roster-batch-plan';
import { approvedPlan } from '../../api/lib/roster-approval';
import { reviewRosterBatch } from '../../api/lib/roster-batch';

const roles = ['gerente','supervisor','vendedor'].map(mapping=>({
  mapping, name:mapping, id:mapping, seller:mapping==='vendedor', alias:'', areaId:'sales',
}));
const row=(line:number,category='gerente',supervisor='',manager=''):BatchRow=>({
  line,name:'Fixture '+String.fromCharCode(65+line),category,supervisor,manager,nomina:'CONTRATO 450',
  legajo:'CONTRATO 450',dni:String(90000000+line),status:'ACTIVO',coaching:false,
});
const member=(n:number):BatchMember=>({
  id:'id'+n,dni:row(n).dni,name:row(n).name,legajo:null,nomina:'CONTRATO 450',active:true,role:'gerente',
  area:'sales',parent:null,manager:null,manual:false,coaching:false,freelance:false,linked:false,
  protected:false,team:null,incomplete:null,ownTeamSales:false,revision:'1',
});
const today='2026-12-21';
const hire=(line:number)=>({line,action:'hire'});
const exit={id:'id9',action:'terminate',date:'2026-12-01',reason:'Fixture'};
function apply(rows:BatchRow[],members:BatchMember[],input:unknown,manual=false) {
  return approvedPlan(planRosterBatch(rows,members,roles),members,input,manual,today);
}
test('Contrato 450 sin número conserva identidades, legajo anterior y omite ausencias',()=>{
  const members=[member(9),{...member(4),legajo:'44'}];
  const rows=[row(2),row(3),row(4)];
  const plan=planRosterBatch(rows,members,roles);
  assert.deepEqual(plan.summary.errors,[]);
  assert.deepEqual(plan.entries.map(e=>e.legajo),[null,null,'44']);
  assert.equal(new Set(plan.entries.map(e=>e.key)).size,3);
  assert.deepEqual(apply(rows,members,[hire(2)]).departures,[]);
  assert.equal(apply(rows,members,[hire(2)]).changes.length,1);
  for(const bad of [undefined,[],[hire(2),hire(2)],[hire(4)],[{line:2,action:'update'}]])
    assert.throws(()=>apply(rows,members,bad));
  assert.throws(()=>apply([row(2),{...row(3),dni:row(2).dni}],members,[hire(2)]));
});
test('desvinculación individual exige ausencia elegible, fecha real, motivo, cuenta libre y sin dependientes',()=>{
  assert.deepEqual(apply([row(2)],[member(9)],[exit]).departures,[{id:'id9',date:exit.date,reason:'Fixture'}]);
  for (const patch of [{date:'2026-02-30'},{date:'2027-01-01'},{reason:' '},{id:'id8'}])
    assert.throws(()=>apply([row(2)],[member(9)],[{...exit,...patch}]));
  for (const patch of [{linked:true},{protected:true},{notice:true},{active:false}])
    assert.throws(()=>apply([row(2)],[{...member(9),...patch}],[exit]));
  assert.throws(()=>apply([row(9)],[member(9)],[exit]));
  assert.throws(()=>apply([row(2)],[member(9),{...member(8),parent:'id9'}],[exit]));
  assert.throws(()=>apply([row(2)],[member(9)],[exit],true));
});
test('no deriva jerarquía de cambios pendientes ni resuelve códigos incompatibles por nombre',()=>{
  const rows=[row(2),row(3,'supervisor','','#2'),row(4,'vendedor','#3','#2')];
  assert.throws(()=>apply(rows,[],[hire(4)]));
  assert.equal(apply(rows,[],rows.map(r=>hire(r.line))).changes.length,3);
  const bad={...rows[1],manager:row(2).name+' NP LEG 123'};
  assert.throws(()=>apply([{...row(2),legajo:'12'},bad],[],[hire(2),hire(3)]));
  const manual=apply([row(3,'supervisor','','@id9')],[member(9)],[hire(3)],true);
  assert.equal(manual.changes[0].manager,'id9');
  assert.throws(()=>apply([row(3,'supervisor','','@id9')],[member(9),member(3)],[hire(3)],true));
});
test('modificación, reactivación y excepción manual conservan UUID',()=>{
  const members=[{...member(3),active:false},{...member(4),manual:true,manager:'id9'},member(9)];
  const rows=[row(3),{...row(4),name:'Nuevo nombre'}];
  const plan=apply(rows,members,[{line:4,action:'update'},{line:3,action:'reactivate'}]);
  assert.deepEqual(plan.changes.map(e=>e.key),['id4','id3']);
  assert.equal(plan.changes[0].manager,'id9');
  assert.equal(plan.changes[0].manual,true);
});
test('vista previa sólo lectura, sesión ajena rechazada y edición invalida confirmación',async()=>{
  const statements:string[]=[];
  const db={query:async(sql:string,args?:unknown[])=>{
    statements.push(sql.trim());
    return {rowCount:args?.[0]==='denied'?0:1,rows:sql.includes('from public.hr_roles r')?roles:[]};
  }} as unknown as Parameters<typeof reviewRosterBatch>[0];
  const view=await reviewRosterBatch(db,'owner',[row(2)],'hash');
  assert.equal(statements[0],'begin isolation level repeatable read read only');
  assert.equal(statements.at(-1),'rollback');
  assert.ok(statements.slice(1,-1).every(sql=>sql.startsWith('select')));
  await assert.rejects(reviewRosterBatch(db,'denied',[row(2)],'hash'),{status:403});
  await assert.rejects(reviewRosterBatch(db,'denied',[row(2)],'hash',undefined,undefined,true),{status:403});
  await assert.rejects(reviewRosterBatch(db,'owner',[row(3)],'hash',view.token,[hire(3)]),{status:409});
  assert.equal(statements.at(-1),'rollback');
});

test('confirmación sintética limita escrituras y auditoría a aprobados y revierte efectos indirectos',async()=>{
  let calls:{sql:string;args:unknown[]}[]=[];
  let conflict=false;
  let projection=false;
  const db={query:async(sql:string,args:unknown[]=[])=>{
    sql=sql.trim();
    calls.push({sql,args});
    if (sql.includes('rebuild_roster_projections')) projection=true;
    const rows=sql.startsWith('select s.id, s.full_name')?[member(9)]
      :sql.includes('from public.hr_roles r')?roles
      :sql.includes('select md5')?[{value:conflict && projection && sql.includes('jsonb_build_array')?'changed':'same'}]:[];
    return {rowCount:sql.startsWith('select 1 from public.profiles p')||sql.includes("where id=$1 and role='admin'")?1:rows.length,rows};
  }} as unknown as Parameters<typeof reviewRosterBatch>[0];
  const rows=[row(2),row(3)];
  const view=await reviewRosterBatch(db,'owner',rows,'hash');
  await reviewRosterBatch(db,'owner',rows,'hash',view.token,[hire(2)]);
  const payload=JSON.parse(String(calls.find(c=>c.sql.startsWith('insert into public.staff_members'))!.args[0]));
  assert.deepEqual(payload.map((p:{dni:string})=>p.dni),[row(2).dni]);
  assert.ok(!calls.some(c=>c.sql.includes('staff_status_events')||c.sql.includes('set active=false')));
  assert.equal(calls.at(-1)?.sql,'commit');
  calls=[];projection=false;conflict=true;
  await assert.rejects(reviewRosterBatch(db,'owner',rows,'hash',view.token,[hire(2)]),{status:409});
  assert.equal(calls.at(-1)?.sql,'rollback');
  calls=[];conflict=false;
  const single=await reviewRosterBatch(db,'admin',[row(2)],'hash',undefined,undefined,true);
  assert.deepEqual(single.absences,[]);
  await reviewRosterBatch(db,'admin',[row(2)],'hash',single.token,[hire(2)],true);
  assert.ok(calls.some(c=>c.sql.includes('insert into public.roster_change_log')));
  assert.ok(!calls.some(c=>c.sql.includes('incorporation_requests')));
  assert.equal(calls.at(-1)?.sql,'commit');
});

test('DNI y nombre parcial conservan la ficha completa y no proponen cambios por forma',()=>{
  const original={...member(2),name:'PERSONA FICTICIA UNO'};
  const plan=planRosterBatch([{...row(2),name:'Uno, Pérsona',dni:'90.000.002'}],[original],roles);
  assert.equal(plan.summary.unchanged,1);
  assert.equal(plan.entries[0].row.name,original.name);
  assert.equal(planRosterBatch([{...row(2),name:'Otro Nombre'}],[original],roles).summary.updates,1);
});
test('gerencia corregida por DNI y UUID, códigos antiguos agrupados y excepciones sin reasignar',()=>{
  const manager={...member(9),name:'Persona Gerente Uno',legajo:'12'};
  const leader={...row(9),name:manager.name,legajo:'12'};
  const sub={...member(2),role:'supervisor',parent:'id9',manager:'id9'};
  const rows=[leader,...[2,3,4].map(i=>row(i,'supervisor','','PERSONA GERENTE NP LEG '+(300+i)))];
  const plan=planRosterBatch(rows,[manager,sub],roles);
  assert.equal(plan.summary.unchanged,2);
  assert.deepEqual(plan.references.map(g=>g.lines),[[3,4]]);
  assert.equal(plan.references[0].target,'@id9');
  assert.deepEqual(plan.summary.incomplete.map(i=>i.line),[3,4]);
  assert.equal(rows[1].manager,'PERSONA GERENTE NP LEG 302');
  const corrected=rows.map(r=>[3,4].includes(r.line)?{...r,manager:'@id9'}:r);
  assert.deepEqual(planRosterBatch(corrected,[manager,sub],roles).summary.incomplete,[]);
  const ambiguous=planRosterBatch(rows,[manager,sub,{...member(8),name:'Persona Gerente Dos'}],roles);
  assert.equal(ambiguous.references.length,0);
  assert.equal(ambiguous.summary.incomplete.length,3);
  const collision=planRosterBatch(rows,[manager,sub,{...member(8),legajo:'302'}],roles);
  assert.ok(collision.summary.incomplete.some(i=>i.line===2));
});
test('mismo cambio de gerencia forma grupo sin mezclar cambios de legajo, ausencias o altas',async()=>{
  const people=[member(8),member(9),...[2,3,4].map(n=>({...member(n),role:'supervisor',parent:'id8',manager:'id8'}))];
  const rows=[row(9),...[2,3,4,5].map(n=>row(n,'supervisor','','@id9'))];
  rows[3].legajo='44';
  const db={query:async(sql:string)=>({rowCount:1,rows:sql.includes('from public.hr_roles r')?roles:
    sql.includes('select s.id, s.full_name')?people:[]})} as unknown as Parameters<typeof reviewRosterBatch>[0];
  const preview=await reviewRosterBatch(db,'owner',rows,'hash');
  assert.deepEqual(preview.groups?.map(g=>g.lines),[[2,3]]);
  assert.ok(preview.proposals?.find(p=>p.line===4)?.differences.some(d=>d.includes('Legajo')));
  assert.equal(preview.absences?.length,1);
});

test('renumeraciones por modalidad mantienen el número por DNI y excluyen diferencias adicionales',async()=>{
  const people=[2,3,4,5,6,7].map(n=>({...member(n),legajo:String(n),nomina:n>=5?'COACHING':'ANTERIOR',coaching:n>=5}));
  const rows=[2,3,4,5,6,7].map(n=>({...row(n),legajo:String(100+n),nomina:'NUEVA'}));
  rows[2].name='Identidad diferente';
  rows[5].legajo='XX';
  const db={query:async(sql:string)=>({rowCount:1,rows:sql.includes('from public.hr_roles r')?roles:
    sql.includes('select s.id, s.full_name')?people:[]})} as unknown as Parameters<typeof reviewRosterBatch>[0];
  const view=await reviewRosterBatch(db,'owner',rows,'hash');
  assert.deepEqual(view.groups?.map(g=>g.lines),[[2,3],[5,6]]);
  assert.match(view.groups![1].text,/Sale de Coaching/);
  const selected=apply(rows,people,view.groups![0].lines.map(line=>({line,action:'update'})));
  assert.deepEqual(selected.changes.map(e=>[e.key,e.legajo]),[['id2','102'],['id3','103']]);
  assert.deepEqual(selected.departures,[]);
});

test('guardar todos los válidos confirma una vez, incluye ingresos y reingresos y deja pendientes y bajas afuera',async()=>{
  const members=[member(9),{...member(4),active:false},member(5),{...member(6),linked:true,active:false}];
  const rows=[row(2),row(3,'supervisor','','#2'),row(4),{...row(5),legajo:'105'},row(6),
    {...row(7),dni:'?'},row(8,'supervisor','','#7'),row(10,'vendedor','#8')];
  const calls:{sql:string;args:unknown[]}[]=[];
  const db={query:async(sql:string,args:unknown[]=[])=>{
    calls.push({sql:sql.trim(),args});
    return {rowCount:1,rows:sql.includes('from public.hr_roles r')?roles:
      sql.includes('select s.id, s.full_name')?members:sql.includes('select md5')?[{value:'same'}]:[]};
  }} as unknown as Parameters<typeof reviewRosterBatch>[0];
  const preview=await reviewRosterBatch(db,'owner',rows,'hash');
  const batch=validBatch(preview.proposals!);
  assert.equal(batch.label,'2 altas, 1 modificación y 1 reactivación');
  assert.equal(batch.pending,4);
  assert.deepEqual(batch.decisions.map(x=>x.line),[2,3,4,5]);
  assert.equal(preview.absences?.length,1);
  const saved=await reviewRosterBatch(db,'owner',rows,'hash',preview.token,batch.decisions);
  assert.equal(saved.saved,4);
  assert.equal(saved.terminated,0);
  assert.equal(calls.filter(c=>c.sql==='commit').length,1);
  assert.ok(!calls.some(c=>c.sql.includes('set active=false')));
  const audit=calls.find(c=>c.sql.startsWith('insert into public.hr_import_runs'))!;
  assert.deepEqual(JSON.parse(String(audit.args[2])).applied.map((a:{line:number})=>a.line),[2,3,4,5]);
});
test('revalidar conserva decisiones independientes y retira las de una jerarquía editada',async()=>{
  const db={query:async(sql:string)=>({rowCount:1,rows:sql.includes('from public.hr_roles r')?roles:[]})} as unknown as Parameters<typeof reviewRosterBatch>[0];
  const rows=[row(2),row(3,'supervisor','','#2'),row(4)];
  const before=await reviewRosterBatch(db,'owner',rows,'hash');
  const after=await reviewRosterBatch(db,'owner',[{...rows[0],legajo:'123'},...rows.slice(1)],'hash');
  assert.deepEqual(retainedDecisions(before.proposals!,after.proposals!,[2,3,4]),[4]);
  await assert.rejects(reviewRosterBatch(db,'owner',rows,'hash',before.token,[hire(3)]),/fila 2/);
});
