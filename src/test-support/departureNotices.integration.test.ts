import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { createClient } from '@supabase/supabase-js';

const dbUrl = process.env.NAVE_TEST_DATABASE_URL;
const url = process.env.NAVE_TEST_SUPABASE_URL;
const anonKey = process.env.NAVE_TEST_SUPABASE_ANON_KEY;
const serviceKey = process.env.NAVE_TEST_SUPABASE_SERVICE_ROLE_KEY;
const enabled = Boolean(dbUrl && url && anonKey && serviceKey &&
  (process.env.POSTGRES_URL || process.env.DATABASE_URL) === dbUrl &&
  process.env.SUPABASE_URL === url && process.env.SUPABASE_ANON_KEY === anonKey &&
  process.env.NAVE_TEST_DATABASE_ACKNOWLEDGE_ISOLATED === '1');
function assertLocal(value: string, port: string) {
  const parsed = new URL(value);
  assert.ok(['127.0.0.1','localhost'].includes(parsed.hostname) && parsed.port === port, 'El destino debe ser exclusivamente local y aislado');
}

test('avisos: borrador privado, telegrama al enviar y auditoría sin baja', { skip: enabled ? undefined : 'Requiere Supabase local aislado.' }, async () => {
  assertLocal(dbUrl!, '54322');
  assertLocal(url!, '54321');
  assertLocal(process.env.POSTGRES_URL || process.env.DATABASE_URL || '', '54322');
  assertLocal(process.env.SUPABASE_URL || '', '54321');
  const { default: notices } = await import('../../api/staff-departure-notices');
  const { default: documents } = await import('../../api/staff-departure-documents');
  const { default: decisions } = await import('../../api/staff-departure-decisions');
  const db = new Client({ connectionString: dbUrl });
  await db.connect();
  const admin = createClient(url!, serviceKey!, { auth: { autoRefreshToken: false, persistSession: false } });
  const stamp = randomUUID(), users:string[] = [], staff:string[] = [], noticeIds:string[] = [], paths:string[] = [];
  const call = async (handler:any, token:string, body?:Record<string,unknown>, query?:Record<string,unknown>) => {
    let status=0, payload:any;
    const response = { status:(code:number)=>{status=code;return response;}, json:(value:unknown)=>{payload=value;return response;} };
    await handler({ method:body?'POST':'GET', headers:{authorization:`Bearer ${token}`}, body, query },response);
    return {status,payload};
  };
  try {
    const roles=(await db.query('select id,area_id,app_role_mapping from public.hr_roles where active')).rows;
    const managerRole=roles.find(r=>r.app_role_mapping==='gerente'), supervisorRole=roles.find(r=>r.app_role_mapping==='supervisor');
    const targetRole=roles.find(r=>!['gerente','supervisor'].includes(r.app_role_mapping))||supervisorRole;
    assert.ok(managerRole&&supervisorRole&&targetRole);
    const add=async(role:any,parent:string|null=null,legajo:string|null=`TEST_${randomUUID()}`)=>{
      let dni:string;
      do { dni=String(60000000+Math.floor(Math.random()*9999999)); } while((await db.query('select 1 from public.staff_members where dni=$1',[dni])).rowCount);
      const result=await db.query(`insert into public.staff_members(full_name,dni,legajo,employment_type,active,area_id,role_id,responsible_staff_id) values($1,$2,$3,$4,true,$5,$6,$7) returning id`,[`TEST ${stamp}`,dni,legajo,legajo?'PLANTA':'COACHING',role.area_id,role.id,parent]);
      staff.push(result.rows[0].id);return result.rows[0].id as string;
    };
    const manager=await add(managerRole), supervisor=await add(supervisorRole,manager), otherSupervisor=await add(supervisorRole,manager), target=await add(targetRole,supervisor);
    const coaching=await add(targetRole,supervisor,null), conflicting=await add(targetRole,supervisor);
    await db.query(`update public.staff_members set is_coaching=true,administrative_status='coaching' where id in ($1,$2)`,[coaching,conflicting]);
    const auth=async(role:string,member:string|null)=>{
      const email=`test-${randomUUID()}@naveplan.local`, password=`Test-${randomUUID()}`;
      const created=await admin.auth.admin.createUser({email,password,email_confirm:true});assert.ifError(created.error);users.push(created.data.user!.id);
      await db.query('insert into public.profiles(id,full_name,role,staff_member_id) values($1,$2,$3::public.app_role,$4)',[created.data.user!.id,'TEST',role,member]);
      const signed=await createClient(url!,anonKey!).auth.signInWithPassword({email,password});assert.ifError(signed.error);return signed.data.session!.access_token;
    };
    const sup=await auth('supervisor',supervisor), other=await auth('supervisor',otherSupervisor), ger=await auth('gerente',manager), rrhh=await auth('rrhh',null);
    const client=(token:string)=>createClient(url!,anonKey!,{global:{headers:{Authorization:`Bearer ${token}`}},auth:{persistSession:false}});
    const draft=await call(notices,sup,{action:'save',staff_member_id:target,reason:'RENUNCIA',reported_departure_date:'2026-11-03'});
    assert.equal(draft.status,201);const id=draft.payload.data.id as string;noticeIds.push(id);
    assert.equal(draft.payload.data.status,'BORRADOR');
    const edit=await call(notices,sup,{action:'save',id,staff_member_id:target,reason:'OTRO',reported_departure_date:'2026-11-04'});
    assert.equal(edit.status,200);assert.equal(edit.payload.data.id,id);
    for(const token of [other,ger,rrhh]){assert.equal((await call(notices,token)).payload.data.some((n:any)=>n.id===id),false);assert.equal((await call(documents,token,undefined,{notice_id:id})).status,403);}
    assert.equal((await call(notices,sup,{action:'submit',id})).status,400);
    assert.equal((await db.query('select status::text from public.staff_departure_notices where id=$1',[id])).rows[0].status,'BORRADOR');
    const path=`departures/${id}/${randomUUID()}.pdf`;paths.push(path);
    assert.ifError((await client(sup).storage.from('rrhh-legajos').upload(path,new Blob(['test'],{type:'application/pdf'}),{contentType:'application/pdf'})).error);
    assert.equal((await call(documents,sup,{notice_id:id,storage_path:path,original_filename:'test.pdf',content_type:'application/pdf',size_bytes:4})).status,200);
    for(const token of [other,ger,rrhh]){
      const rows=await client(token).from('staff_departure_notices').select('id').eq('id',id);assert.ifError(rows.error);assert.equal(rows.data.length,0);
      const signed=await client(token).storage.from('rrhh-legajos').createSignedUrl(path,60);assert.ok(signed.error,'un tercero no accede al archivo del borrador');
    }
    assert.ifError((await client(sup).storage.from('rrhh-legajos').createSignedUrl(path,60)).error);
    const noLegajo=await call(notices,sup,{action:'save',staff_member_id:coaching,reason:'OTRO',reported_departure_date:'2026-11-03'});
    assert.equal(noLegajo.status,201);noticeIds.push(noLegajo.payload.data.id);assert.equal((await call(notices,sup,{action:'submit',id:noLegajo.payload.data.id})).status,200);
    const ambiguous=await call(notices,sup,{action:'save',staff_member_id:conflicting,reason:'OTRO',reported_departure_date:'2026-11-03'});
    assert.equal(ambiguous.status,201);noticeIds.push(ambiguous.payload.data.id);assert.equal((await call(notices,sup,{action:'submit',id:ambiguous.payload.data.id})).status,400);
    assert.equal((await db.query('select status::text from public.staff_departure_notices where id=$1',[ambiguous.payload.data.id])).rows[0].status,'BORRADOR');
    assert.equal((await call(notices,sup,{action:'submit',id})).status,200);
    assert.ok((await call(notices,ger)).payload.data.some((n:any)=>n.id===id));
    assert.equal((await call(decisions,ger,{notice_id:id,decision:'CONFIRMADO',reason:'test'})).status,403);
    assert.equal((await call(decisions,rrhh,{notice_id:id,decision:'CONFIRMADO',reason:'test'})).status,200);
    assert.equal((await db.query('select active from public.staff_members where id=$1',[target])).rows[0].active,true);
    assert.equal((await db.query('select count(*)::int n from public.staff_departure_notice_decisions where notice_id=$1',[id])).rows[0].n,1);
  } finally {
    if(paths.length) await admin.storage.from('rrhh-legajos').remove(paths);
    for(const id of noticeIds) await db.query('delete from public.staff_departure_notices where id=$1',[id]);
    for(const id of users){await db.query('delete from public.profiles where id=$1',[id]);await admin.auth.admin.deleteUser(id);}
    for(const id of staff.reverse()) await db.query('delete from public.staff_members where id=$1',[id]);
    await db.end();
  }
});
