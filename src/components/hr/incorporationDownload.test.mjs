import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import pg from 'pg';
import {privateDocumentUrl} from './incorporationDownload.ts';

test('descarga privada: autorización vigente antes de firmar',async t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`
    CREATE TABLE profiles(id,role,staff_member_id);
    INSERT INTO profiles VALUES ('own','supervisor','s'),('peer','supervisor','p'),
      ('mgr','gerente','m'),('other','gerente','x'),('hr','rrhh',null),('admin','admin',null),('dir','direccion',null);
    CREATE TABLE staff_members(id,responsible_staff_id);
    INSERT INTO staff_members VALUES ('s','m'),('m',null),('x',null);
    CREATE TABLE incorporation_requests(id,requested_by,status,supervisor_staff_id);
    INSERT INTO incorporation_requests VALUES ('req','own','borrador','s');
    CREATE TABLE incorporation_request_documents(request_id,document_kind,original_filename,content_type,size_bytes,uploaded_at,storage_path);
    INSERT INTO incorporation_request_documents VALUES ('req','cv','demo.pdf','application/pdf',1,0,'incorporations/req/demo.pdf');
  `);
  // Run the handler's scope query in memory, without a pg connection.
  let connects=0;
  t.mock.method(pg.Pool.prototype,'connect',async()=>{
    connects++;
    return {release(){},query(sql,args){
      const rows=db.prepare(sql.replaceAll('public.','')).all(Object.fromEntries(args.map((x,i)=>['$'+(i+1),x])));
      return {rows,rowCount:rows.length};
    }};
  });
  process.env.SUPABASE_URL='https://example.invalid';
  process.env.SUPABASE_ANON_KEY='synthetic';
  process.env.CLOUDFLARE_HYPERDRIVE='false';
  process.env.POSTGRES_URL='postgresql://localhost:54322/test';
  t.mock.method(globalThis,'fetch',async(_,opts)=>{
    const id=opts.headers.Authorization.slice(7);
    return Response.json({id},{status:id==='expired'?401:200});
  });
  const {default:handler}=await import('../../../api/incorporation-documents.ts');
  const doc={document_kind:'cv',storage_path:'incorporations/req/demo.pdf'};
  async function check(user,expected,ref=doc){
    let status=0,body,calls=0;
    const read=async path=>{
      const res={status(n){status=n;return res},json(data){body=data;return res}};
      await handler({method:'GET',headers:{authorization:'Bearer '+user},query:{request_id:new URL(path,'https://example.invalid').searchParams.get('request_id')}},res);
      if(status!==200)throw Error('denied');
      return body;
    };
    const result=privateDocumentUrl('req',ref,read,async(...args)=>{
      calls++;
      assert.deepEqual(args,['rrhh-legajos',doc.storage_path,60]);
      return 'synthetic';
    });
    if(expected===200)assert.equal(await result,'synthetic');
    else await assert.rejects(result);
    assert.equal(status,expected===409?200:expected);
    assert.equal(calls,expected===200?1:0);
  }
  await check('expired',401);
  assert.equal(connects,0);
  await check('own',200);
  for(const user of ['peer','mgr','other','hr','admin','dir'])await check(user,403);
  db.exec("UPDATE incorporation_requests SET status='pendiente_aprobacion'");
  for(const user of ['own','mgr','hr','admin','dir'])await check(user,200);
  await check('other',403);
  await check('peer',403);
  await check('own',0,{...doc,storage_path:'incorporations/else/demo.pdf'});
  db.exec("UPDATE incorporation_request_documents SET storage_path='incorporations/req/new.pdf'");
  await check('own',409);
});
