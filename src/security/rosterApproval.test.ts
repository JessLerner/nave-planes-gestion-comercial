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
