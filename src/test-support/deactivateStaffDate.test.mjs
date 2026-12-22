import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { deactivateStaff } from '../../api/lib/deactivate-staff.ts';

// Run the helper SQL against a synthetic schema. Model only the date fallback
// shared by the immediate Legajos trigger and the deferred batch rebuild.
for (const deferred of [false,true]) {
  test('fecha retroactiva de baja con reconstrucción '+(deferred?'diferida':'inmediata'), async t=>{
    const db=new DatabaseSync(':memory:');
    t.after(()=>db.close());
    db.function('now',()=> '2026-12-18');
    db.exec(`
      create table staff_members(id,active,responsible_staff_id,effective_manager_staff_id,deactivated_at,deactivation_type,deactivation_reason,updated_at);
      create table profiles(staff_member_id);
      create table staff_status_events(staff_member_id,event_type,reason,supervisor_staff_id,manager_staff_id,created_by,occurred_at);
      create table sellers(staff_member_id,active,termination_date);
      insert into staff_members(id,active) values ('staff',1);
      insert into sellers values ('staff',1,null),('other',1,null),('old',0,'2026-01-01');
    `);
    const rebuild="update sellers set active=0,termination_date=coalesce(termination_date,'2026-12-18') where staff_member_id in (select id from staff_members where not active)";
    if(!deferred)db.exec('create trigger sync after update on staff_members begin '+rebuild+'; end');
    const database={async query(sql,args){
      const stmt=db.prepare(sql.replaceAll('public.','').replaceAll('::date','').replace(' for update',''));
      const rows=stmt.all(Object.fromEntries(args.map((value,i)=>['$'+(i+1),value])));
      return {rows,rowCount:rows.length};
    }};
    const date='2026-12-02';
    await deactivateStaff(database,'staff','actor',date,'synthetic');
    if(deferred)db.exec(rebuild);
    const row=db.prepare(`select s.active,s.termination_date,m.deactivated_at,e.occurred_at
      from staff_members m join sellers s on s.staff_member_id=m.id
      join staff_status_events e on e.staff_member_id=m.id`).get();
    assert.deepEqual({...row},{active:0,termination_date:date,deactivated_at:date,occurred_at:date});
    assert.equal(db.prepare("select count(*) n from sellers where (staff_member_id='other' and active and termination_date is null) or (staff_member_id='old' and termination_date='2026-01-01')").get().n,2);
  });
}
