import assert from 'node:assert/strict';
import {createHash,createHmac,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import pg from 'pg';
const repo=process.argv[2];
if(!repo || process.env.POSTGRES_URL!=='postgresql://postgres@127.0.0.1:55429/postgres') throw new Error('Fixture loopback inválido');
const admin='00000000-0000-4000-8000-000000000001';
const director='00000000-0000-4000-8000-000000000002';
const supervisor='00000000-0000-4000-8000-000000000003';
const pool=new pg.Pool({connectionString:process.env.POSTGRES_URL});
const load=name=>import(pathToFileURL(resolve(repo,'api',name)).href);
const {default:handler}=await load('price-lists.ts');
const {receivePriceSheet}=await load('price-sheet-receiver.ts');
const ingest='synthetic-ingest-'.repeat(3);
const reader=process.env.LISTAS_READER_HMAC;
const writer=process.env.LISTAS_BACKUP_HMAC;
const source=process.env.PRICE_SHEETS_SPREADSHEET_ID;
const files=new Map();
let writes=0, loss=true, deliveries=0, override='DICIEMBRE 2026', failWriter=false, amount=100000, corruptRead=false;
const tabs=()=>['RENAULT','JEEP','PEUGEOT','CITROEN','FIAT','LEAPMOTOR'].map(title=>({
 title,hidden:!['FIAT','PEUGEOT'].includes(title),values:[
 [override],
 ['CÓDIGO','MODELO','TIPO','CUOTAS','VALOR BÁSICO','CUOTA PURA','CUOTA 1','NORMAL 1 PAGO','NORMAL 3 PAGO','ULTRA','CUOTAS'],
 ['','','','','','','','','','','2 A 84'],
 ['S1','Modelo sintético','80/20',84,amount,1000,800,300,400,500,1200],
 ],
}));
const deliver=async body=>{
 const payload=JSON.stringify({sourceId:source,...body}),stamp=String(Date.now());
 return receivePriceSheet(new Request('https://test.invalid/ingest',{method:'POST',body:payload,headers:{
   'x-listas-time':stamp,'x-listas-signature':createHmac('sha256',ingest).update(stamp+'\n'+payload).digest('base64url'),
 }}),()=>pool.connect(),ingest,source);
};
globalThis.fetch=async (url,options)=>{
 if(String(url).endsWith('/auth/v1/user')) return Response.json({id:options.headers.Authorization.slice(7)});
 const isReader=url===process.env.LISTAS_MANUAL_WEB_APP_URL, key=isReader?reader:writer;
 const purpose=isReader?'reader':'backup';
 const {stamp,nonce,payload,signature}=JSON.parse(options.body);
 const sign=value=>createHmac('sha256',key).update(value).digest('base64url');
 assert.equal(signature,sign(['listas-'+purpose+'-request',stamp,nonce,payload].join('\n')));
 const req=JSON.parse(payload);
 let answer;
 if(isReader){
  const leaseId=randomUUID();
  const {job}=await (await deliver({action:'claim',leaseId,jobId:req.jobId})).json();
  if(job){
   deliveries++;
   const completion={action:'complete',leaseId,jobId:req.jobId,sheetTitle:'Sintética',tabs:tabs()};
   assert.equal((await deliver(completion)).status,200);
   assert.equal((await deliver(completion)).status,200);
   assert.equal((await deliver({...completion,sheetTitle:'Conflicto'})).status,409);
  }
  if(loss && job){loss=false;throw new Error('respuesta de Google perdida');}
  answer={jobId:req.jobId};
 }else if(failWriter){throw new Error('Destino no disponible');}
 else if(req.action==='read'){answer={contentBase64:files.has(req.key) && corruptRead ? 'eA==' : files.get(req.key)??null};}
 else {
  assert.match(req.displayName,/^Listas - .+ - \d{4}-\d{2} - v\d+\.xlsx$/);
  const created=!files.has(req.key);
  if(created){files.set(req.key,req.contentBase64);writes++;}
  answer={created};
 }
 const result=JSON.stringify(answer);
 return Response.json({nonce,payload:result,signature:sign(['listas-'+purpose+'-response',nonce,result].join('\n'))});
};
const post=async (actor,action='sync_google_sheet')=>{
 const capture={statusCode:null,payload:null,status(n){this.statusCode=n;return this;},json(body){this.payload=body;return this;}};
 await handler({method:'POST',headers:{authorization:'Bearer '+actor},body:{action}},capture);
 return capture;
};
const finish=async (actor, start)=>{
 let result=start;
 for(let i=0;i<8 && ['pending','running'].includes(result.payload.job.state);i++){
  result=await post(actor,'sheet_job_status');
 }
 return result;
};
try{
 assert.equal((await post(supervisor)).statusCode,403);
 failWriter=true;
 const [first,second]=await Promise.all([post(admin),post(director)]);
 assert.equal(first.statusCode,202);assert.equal(second.statusCode,202);
 assert.equal(first.payload.job.id,second.payload.job.id);
 assert.equal(first.payload.job.state,'pending');
 assert.equal((await post(admin,'sheet_job_status')).payload.job.state,'running');
 assert.equal(deliveries,1);
 assert.equal((await post(admin,'sheet_job_status')).payload.job.state,'running');
 assert.equal((await pool.query("select count(*)::int n from price_list_versions where status='published_to_managers'")).rows[0].n,0);
 failWriter=false;
 corruptRead=true;
 await pool.query("update price_sheet_jobs set backup_retry_after=clock_timestamp() where state='running'");
 const corrupted=await post(director,'sheet_job_status');
 assert.equal(corrupted.payload.job.state,'running');
 assert.equal((await pool.query("select count(*)::int n from price_list_versions where status='published_to_managers'")).rows[0].n,0);
 assert.equal(writes,1);
 corruptRead=false;
 await pool.query("update price_sheet_jobs set backup_retry_after=clock_timestamp() where state='running'");
 const recovered=await post(director,'sheet_job_status');
 assert.equal(recovered.payload.job.state,'running');
 assert.equal(recovered.payload.job.backup_verified,1);
 assert.equal(recovered.payload.job.backup_total,2);
 assert.equal(writes,1);
 assert.equal((await pool.query("select count(*)::int n from price_list_versions where status='published_to_managers'")).rows[0].n,0);
 const [parallelA,parallelB]=await Promise.all([post(admin,'sheet_job_status'),post(director,'sheet_job_status')]);
 assert.ok([parallelA,parallelB].some(result=>result.payload.job.backup_verified===2));
 assert.equal(writes,2);
 assert.equal((await post(director,'sheet_job_status')).payload.job.state,'success');
 const {backup_receipts,prepared_batch}=(await pool.query("select backup_receipts,prepared_batch from price_sheet_jobs where id=$1",[recovered.payload.job.id])).rows[0];
 assert.equal(backup_receipts.length,2);
 for(const receipt of backup_receipts){
  const bytes=Buffer.from(files.get(receipt.key),'base64');
  assert.equal(receipt.digest,createHash('sha256').update(bytes).digest('hex'));
 }
 assert.ok(prepared_batch.every(version=>!Object.hasOwn(version,'contentBase64')));
 assert.equal(writes,2);
 assert.ok([...files].every(([key,value])=>key.endsWith('.xlsx') && Buffer.from(value,'base64').subarray(0,2).toString()==='PK'));
 assert.equal((await pool.query("select count(*)::int n from price_list_versions where status='published_to_managers'")).rows[0].n,2);
 assert.equal((await finish(admin,await post(admin))).payload.job.state,'success');
 assert.equal(writes,2);
 await pool.query("update price_sheet_jobs set backup_receipts=null where backup_receipts is not null");
 await pool.query("update price_list_versions set sheet_snapshot_hash=repeat('a',64)");
 assert.equal((await finish(admin,await post(admin))).payload.job.state,'success');
 assert.equal(writes,2);
 assert.ok((await pool.query("select has_function_privilege('listas_ingest','public.compare_legacy_price_sheet(uuid,text,text,date,jsonb)','execute') allowed")).rows[0].allowed);
 assert.equal((await pool.query("select has_function_privilege('authenticated','public.compare_legacy_price_sheet(uuid,text,text,date,jsonb)','execute') allowed")).rows[0].allowed,false);
 amount=100001;
 await pool.query("update price_list_versions set sheet_source_tab='desconocida' where brand='Fiat'");
 const uncertain=await finish(admin,await post(admin));
 assert.equal(uncertain.payload.job.state,'error');
 assert.ok(uncertain.payload.job.results.some(row=>row.status==='indeterminate' && row.message.includes('identidad')));
 assert.equal(writes,2);
 assert.equal((await pool.query("select count(*)::int n from price_list_versions")).rows[0].n,2);
 await pool.query("update price_list_versions set sheet_source_tab='FIAT' where brand='Fiat'");
 const missing=(await pool.query("delete from price_list_factory_values f using price_list_items i,price_list_versions v where f.price_list_item_id=i.id and i.price_list_version_id=v.id and v.brand='Fiat' returning f.*")).rows[0];
 const incomplete=await finish(admin,await post(admin));
 assert.ok(incomplete.payload.job.results.some(row=>row.status==='indeterminate' && row.message.includes('datos comerciales')));
 assert.equal(writes,2);
 await pool.query("insert into price_list_factory_values values($1,$2)",[missing.price_list_item_id,missing.cuota_1_value]);
 const firstLegacyChange=await finish(admin,await post(admin));
 assert.equal(firstLegacyChange.payload.job.state,'success');
 assert.equal(writes,4);
 assert.equal((await finish(admin,await post(admin))).payload.job.state,'success');
 assert.equal(writes,4);
 assert.equal((await pool.query("select count(*)::int n from price_list_versions where status='published_to_managers' and version_number=2")).rows[0].n,2);
 await pool.query("update price_list_items set base_surcharge=5 where price_list_version_id in (select id from price_list_versions where status='published_to_managers')");
 override='ENERO 2027';
 const rejected=await finish(director,await post(director));
 assert.equal(rejected.payload.job.state,'error');
 assert.equal((await pool.query("select count(*)::int n from price_list_versions where status='published_to_managers' and effective_date='2026-12-01'")).rows[0].n,2);
 console.log('PASS: POST/receiver firmados, roles, actores simultáneos, incompatibilidad, HTTP perdido, recuperación, no-op, indeterminado y rollback por ajustes');
}finally{await pool.end();}
