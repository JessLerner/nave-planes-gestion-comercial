import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import assert from 'node:assert/strict';

test('un candidato visible no autoriza el archivo de otra solicitud con igual UUID',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const rule=(file,policy)=>{
      const sql=readFileSync(new URL('../supabase/migrations/'+file,import.meta.url),'utf8');
      return sql.split('create policy '+policy+' on storage.objects')[1].split(';')[0].split('using (')[1].trim().slice(0,-1)
        .replaceAll('public.','').replaceAll('::text','')
        .replaceAll('(storage.foldername(name))[1]','prefix')
        .replaceAll('(storage.foldername(name))[2]','object_id')
        .replaceAll('auth.uid()','viewer');
    };
    db.exec(`
      create table recruitment_candidates(id,target_team_id,proposed_by);
      insert into recruitment_candidates values('same','team','peer');
      create table incorporation_requests(id,supervisor_staff_id,requested_by,status);
      insert into incorporation_requests values('same','s','owner','borrador');
    `);
    db.function('can_manage_recruitment_team',team=>0);
    let viewer='peer';
    db.function('can_access_incorporation',(s,owner,status)=>owner===viewer?1:0);
    const match=(predicate,prefix='incorporations')=>db.prepare(`
      with object(bucket_id,prefix,object_id,viewer) as (values('rrhh-legajos',?,'same',?))
      select (${predicate}) as permitted from object`).get(prefix,viewer).permitted;
    const candidate=rule('20261027_006_recruitment_and_private_documents.sql','"rrhh_legajos_read_by_candidate_scope"');
    const request=rule('20261106_039_sprint5_production_reconciliation.sql','incorporation_storage_private_drafts_read');
    assert.equal(match(candidate),1);
    assert.equal(match(request),0);
    const guard=rule('20261217183000_incorporation_storage_scope_guard.sql','incorporation_storage_scope_guard');
    assert.equal(match('('+candidate+' or '+request+') and ('+guard+')'),0);
    assert.equal(match(guard,'candidates'),1);
    viewer='owner';
    assert.equal(match(guard),1);
  }finally{db.close();}
});
