import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';

const file='api/staff-departure-documents.ts';
const source=readFileSync(file,'utf8');
const prior=execFileSync('git',['show','4e9cf5e:'+file],{encoding:'utf8'});
const db=new DatabaseSync(':memory:');
db.exec(`
  CREATE TABLE staff_departure_notices(id,reported_by,supervisor_staff_id,status);
  INSERT INTO staff_departure_notices VALUES('draft','author','team','BORRADOR');
  CREATE TABLE profiles(id,role,staff_member_id);
  INSERT INTO profiles VALUES('author','supervisor','team'),('peer','supervisor','peer'),('hr','rrhh',null),('boss','gerente','boss');
  CREATE TABLE staff_members(id,responsible_staff_id);
  INSERT INTO staff_members VALUES('boss',null),('team','boss');
  CREATE TABLE staff_departure_notice_documents(notice_id,uploaded_at,storage_path);
  CREATE TABLE objects(bucket_id,name,owner_id,metadata,created_at);
  INSERT INTO objects VALUES('rrhh-legajos','departures/draft/telegrama-1-demo.pdf','author','{}',2),
    ('rrhh-legajos','departures/draft/telegrama-2-other.pdf','peer','{}',3);
`);
// Execute the handlers' actual predicates with schema names and PostgreSQL casts removed.
function query(sql,user){
  return db.prepare(sql.replaceAll('public.','').replaceAll('storage.','').replace(/::(text|uuid)/g,''))
    .all({'$1':'draft','$2':user}).length;
}
test('document metadata: previous API permits HR, candidate restricts drafts to author',()=>{
  const allowed=s=>s.match(/select 1 from public.staff_departure_notices n join public.profiles[^\x60]+/)[0];
  assert.equal(query(allowed(prior),'hr'),1);
  assert.equal(query(allowed(source),'author'),1);
  for(const role of ['peer','hr','boss'])assert.equal(query(allowed(source),role),0);
});
test('recover only own newer object on a private draft',()=>{
  const sql=source.match(/select o.name storage_path[^\x60]+/)[0];
  assert.equal(query(sql,'author'),1);
  for(const role of ['peer','hr','boss'])assert.equal(query(sql,role),0);
  db.exec("INSERT INTO staff_departure_notice_documents VALUES('draft',3,'registered')");
  assert.equal(query(sql,'author'),0);
  db.exec("UPDATE staff_departure_notice_documents SET uploaded_at=1");
  assert.equal(query(sql,'author'),1);
  db.exec("UPDATE staff_departure_notices SET status='PENDIENTE_REVISION'");
  assert.equal(query(sql,'author'),0);
});
