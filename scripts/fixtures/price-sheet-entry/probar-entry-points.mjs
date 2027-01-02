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
try{
 assert.equal((await post(supervisor)).statusCode,403);
 failWriter=true;
 const [first,second]=await Promise.all([post(admin),post(director)]);
 assert.equal(first.statusCode,202);assert.equal(second.statusCode,202);
 assert.equal(first.payload.job.id,second.payload.job.id);
 assert.equal(first.payload.job.state,'running');
 assert.equal(deliveries,1);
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
 assert.equal(recovered.payload.job.state,'success');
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
 assert.equal((await post(admin)).payload.job.state,'success');
 assert.equal(writes,2);
 const archivedReceipt = (await pool.query("select id,backup_receipts from price_sheet_jobs where backup_receipts is not null")).rows[0];
 await pool.query("update price_sheet_jobs set backup_receipts=null where id=$1",[archivedReceipt.id]);
 amount=100001;
 const uncertain=await post(admin);
 assert.equal(uncertain.payload.job.state,'error');
 assert.ok(uncertain.payload.job.results.some(row=>row.status==='indeterminate'));
 assert.equal(writes,2);
 assert.ok([...files].every(([key,value])=>key.endsWith('.xlsx') && Buffer.from(value,'base64').subarray(0,2).toString()==='PK'));
 assert.equal((await pool.query("select count(*)::int n from price_list_versions")).rows[0].n,2);
 await pool.query("update price_sheet_jobs set backup_receipts=$2::jsonb where id=$1",[archivedReceipt.id,JSON.stringify(archivedReceipt.backup_receipts)]);
 await pool.query("update price_list_items set base_surcharge=5 where price_list_version_id in (select id from price_list_versions where status='published_to_managers')");
 override='ENERO 2027';
 const rejected=await post(director);
 assert.equal(rejected.payload.job.state,'error');
 assert.equal((await pool.query("select count(*)::int n from price_list_versions where status='published_to_managers' and effective_date='2026-12-01'")).rows[0].n,2);
 console.log('PASS: POST/receiver firmados, roles, actores simultáneos, incompatibilidad, HTTP perdido, recuperación, no-op, indeterminado y rollback por ajustes');
}finally{await pool.end();}
