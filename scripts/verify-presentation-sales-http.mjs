import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
// Dedicated database, Auth, PostgREST and Edge Runtime. No production configuration is loaded.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {randomUUID,randomBytes,createHmac} from 'node:crypto';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {build} from 'esbuild';
import {Miniflare,Log,LogLevel,convertV4MiniflareOptions} from 'miniflare';
import pg from 'pg';
import { PDFDocument } from 'pdf-lib';

const tag='rev17_'+randomUUID().replaceAll('-','');
const isolated=process.argv.includes('--isolated-gateway');
const documentFlow=process.argv.includes('--document-flow');
if(documentFlow && !isolated) throw Error('Document flow requires disposable database');
const postgres=isolated ? tag+'-pg' : 'supabase_db_naveplan_local_bootstrap';
const network=isolated ? tag : 'supabase_network_naveplan_local_bootstrap';
const secret=randomBytes(36).toString('hex');
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const temp=mkdtempSync(join(tmpdir(),'nave-rev17-'));
const containers=[];
let db,worker,producer,created=false,networkCreated=false;
const read=(file)=>readFileSync(file,'utf8');
function ddl(file,table){
  const match=read('supabase/migrations/'+file).match(new RegExp('create table (?:if not exists )?public\\.'+table+' \\(.*?\\n\\);','s'));
  assert.ok(match,table);return match[0];
}
function service(name,image,port,env,args=[],extra=[]){
  const label=tag+'-'+name;
  docker('run','-d','--name',label,'--network',network,'-p','127.0.0.1::'+port,
    ...Object.entries(env).flatMap(([k,v])=>['-e',k+'='+v]),...extra,image,...args);
  containers.push(label);
  return 'http://'+docker('port',label,String(port)).split('\n')[0];
}
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function ready(url){
  for(let i=0;i<80;i++){try{if((await fetch(url)).ok)return;}catch{}await pause(250);}
  throw Error('Servicio local no disponible: '+url);
}
function serviceToken(role='service_role'){
  const encode=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
  const data=encode({alg:'HS256',typ:'JWT'})+'.'+encode({role,exp:Math.floor(Date.now()/1000)+3000});
  return data+'.'+createHmac('sha256',secret).update(data).digest('base64url');
}
const ids={own:randomUUID(),other:randomUUID(),bad:randomUUID(),error:randomUUID()};
try {
  if(isolated){
    docker('network','create',network);networkCreated=true;
    service('pg','postgres:17.12-alpine',5432,{POSTGRES_PASSWORD:secret});
    for(let i=0;i<60;i++){
      try {docker('exec',postgres,'pg_isready','-h','127.0.0.1','-U','postgres');break;} catch {await pause(250);}
    }
    docker('exec',postgres,'psql','-U','postgres','-v','ON_ERROR_STOP=1','-c','create role anon; create role authenticated; create role service_role bypassrls;');
  }
  const dbAddress=docker('port',postgres,'5432');
  assert.match(dbAddress,isolated ? /^127\.0\.0\.1:\d+$/ : /^127\.0\.0\.1:54322$/);
  docker('exec',postgres,'createdb','-U','postgres','-T','template0',tag);created=true;
  const pass=encodeURIComponent(isolated ? secret : docker('exec',postgres,'printenv','POSTGRES_PASSWORD'));
  const uri=host=>'postgres://postgres:'+pass+'@'+host+'/'+tag;
  db=new pg.Client({connectionString:uri(dbAddress)});await db.connect();
  await db.query("create schema auth; create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid$$");
  const auth=service('auth','public.ecr.aws/supabase/gotrue:v2.197.0',9999,{
    GOTRUE_API_HOST:'0.0.0.0',PORT:'9999',API_EXTERNAL_URL:'http://localhost:9999',
    GOTRUE_SITE_URL:'http://localhost',GOTRUE_DB_DRIVER:'postgres',GOTRUE_DB_DATABASE_URL:uri(postgres)+ '?search_path=auth',
    GOTRUE_JWT_SECRET:secret,GOTRUE_JWT_AUD:'authenticated',GOTRUE_JWT_ISSUER:'http://gateway.test/auth/v1',GOTRUE_JWT_DEFAULT_GROUP_NAME:'authenticated',GOTRUE_EXTERNAL_EMAIL_ENABLED:'true',GOTRUE_MAILER_AUTOCONFIRM:'true'
  });
  await ready(auth+'/health');
  async function login(name){
    const body=JSON.stringify({email:name+'@example.test',password:randomUUID()});
    const send=path=>fetch(auth+path,{method:'POST',headers:{'Content-Type':'application/json'},body});
    assert.equal((await send('/signup')).status,200);
    const response=await send('/token?grant_type=password');assert.equal(response.status,200);
    return response.json();
  }
  const owner=await login('supervisor-a'),other=await login('supervisor-b');
  const base='20261024_001_nave_planes_schema.sql';
  const schema=read('supabase/migrations/'+base);
  await db.query(schema.slice(schema.indexOf('create type public.app_role'),schema.indexOf('create table public.profiles'))+
    ['profiles','teams','sellers','sales_operations','scoring_records'].map(t=>ddl(base,t)).join('\n')+
    ddl('20261024_003_scoring_landing_zone.sql','source_sync_runs')+
    ddl('20261031_033_price_lists_circulars.sql','commercial_documents')+
    'alter table public.teams add active boolean default true,add is_sales_team boolean default true;alter table public.profiles add staff_member_id uuid;');
  await db.query("create function public.current_app_role() returns public.app_role language sql stable as 'select role from public.profiles where id=auth.uid()'");
  for(const file of ['20261025_005_staff_directory.sql','20261030_020_sales_operations_persistence.sql','20261114_045_app_control_sales_ingestion.sql','20261130170000_atomic_app_control_sales.sql','20261130170100_seller_source_alias_approvals.sql','20261210174500_presentation_drafts.sql','20261211100000_presentation_sales_minute.sql','20261212220000_sales_subscription_client.sql','20261227193000_presentation_draft_details.sql','20261227193100_presentation_contract_front.sql','20261227193200_presentation_confirmation.sql','20261227224604_presentation_private_postgres.sql','20261227234515_presentation_return_to_draft.sql'])await db.query(read('supabase/migrations/'+file));
  await db.query('grant select, insert, update on public.source_sync_runs, public.sales_operations, public.source_sync_errors to service_role; grant select, update on public.sellers to service_role;');
  const roster = [];
  const aliases = ['Vendedor parte A','Vendedor parte B'];
  for(const [i,session] of [owner,other].entries()){
    const staff=randomUUID(),team=randomUUID(),sellerStaff=randomUUID();
    await db.query("insert into public.staff_members(id,full_name,role) values($1,$2,'supervisor'),($3,$4,'vendedor')",[
      staff,'Supervisor '+i,sellerStaff,'Vendedor '+i
    ]);
    await db.query('insert into public.teams(id,name,branch,supervisor_staff_id) values($1,$2,$3,$4)',[team,'Equipo '+i,'Test',staff]);
    await db.query("insert into public.profiles(id,full_name,role,team_id,staff_member_id) values($1,'Supervisor','supervisor',$2,$3)",[session.user.id,team,staff]);
    const { rows: [seller] } = await db.query("insert into public.sellers(full_name,team_id,hire_date,staff_member_id) values('Vendedor',$1,current_date,$2) returning id",[team,sellerStaff]);
    roster.push({ seller_id: seller.id, team_id: team });
    await db.query(`
      insert into public.seller_source_alias_approvals
      (source_key,source_identity_key,source_name,staff_member_id,valid_from,evidence_ref,approved_by)
      values ('app_control_operaciones:id_ventas',$1,$2,$3,'2026-11-01','evidencia-sintetica',$4)
    `,['fixture-'+i,aliases[i],sellerStaff,owner.user.id]);
  }
  await db.query("insert into public.sales_operations(operation_date,client_name,brand,seller_id,team_id) select current_date,'Manual','Prueba',id,team_id from public.sellers limit 1");
  const rest=service('rest','public.ecr.aws/supabase/postgrest:v16.5',3000,{PGRST_DB_URI:uri(postgres),PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_JWT_SECRET:secret});
  await ready(rest+'/');
  const fixture='https://script.google.com/macros/s/synthetic/exec';
  // Container-only HTTP producer. Redirect only the fixed test export URL and the SDK gateway prefix.
  let n=0;
  producer=createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    const b=JSON.parse(body);
    if(req.method!=='POST'||b.action!=='exportIdVentas'||b.token!==secret){res.writeHead(401);res.end();return;}
    n++;
    const row=(id,team,sx=null)=>({'ID Venta':id,Fecha:'2026-11-24',Cliente:'Cliente sintético',Marca:'Prueba',Vendedor:aliases[team] ?? 'Identidad pendiente','Equipo de Venta':'Etiqueta externa '+team,'N° Suscripción':sx});
    res.setHeader('Content-Type','application/json');
    const otherSale = {...row(ids.other,1,'SX-123'), Cliente:'Otro cliente sintético'};
    res.end(JSON.stringify({status:'success',data:{idVentas:[row(ids.own,0,n>=3?'SX-123':null),otherSale,row(ids.bad,0),row(ids.bad,0),row(ids.error,n===1?0:99),row(null,0)],filasSinId:[7]}}));
  });
  await new Promise(resolve=>producer.listen(0,'127.0.0.1',resolve));
  const prelude=`const nativeFetch=globalThis.fetch.bind(globalThis);
globalThis.fetch=(input,init)=>{
  const u=String(input instanceof Request?input.url:input);
  if(u===${JSON.stringify(fixture)})return nativeFetch('http://host.docker.internal:${producer.address().port}',init);
  const authPrefix='http://gateway.test/auth/v1/';
  if(u.startsWith(authPrefix)){
    const target='http://${tag}-auth:9999/'+u.slice(authPrefix.length);
    return nativeFetch(input instanceof Request ? new Request(target,input) : target,init);
  }
  const prefix='http://gateway.test/rest/v1/';
  if(u.startsWith(prefix))return nativeFetch('http://${tag}-rest:3000/'+u.slice(prefix.length),init);
  throw Error('Destino fuera de la prueba');
};`;
  await build({entryPoints:['supabase/functions/sync-app-control-sales/index.ts'],bundle:true,platform:'browser',format:'esm',
    plugins:[{name:'local-sdk',setup(b){b.onResolve({filter:/^https:\/\/esm\.sh\//},()=>({path:import.meta.resolve('@supabase/supabase-js').startsWith('file:') ? fileURLToPath(import.meta.resolve('@supabase/supabase-js')) : ''}));}}],banner:{js:prelude},outfile:join(temp,'index.ts')});
  const edgeEnv={
    INGEST_SHARED_SECRET:secret,NAVE_VENTAS_EXPORT_TOKEN:secret,APP_CONTROL_VENTAS_URL:fixture,
    SUPABASE_URL:'http://gateway.test',SUPABASE_ANON_KEY:serviceToken('anon'),SUPABASE_SERVICE_ROLE_KEY:serviceToken(),
    NAVE_VENTAS_INGEST_OPERATOR_ID:owner.user.id
  };
  const startEdge=(label,env)=>service(label,'public.ecr.aws/supabase/edge-runtime:v1.77.9',9000,env,
    ['start','--main-service','/test'],['-v',temp+':/test:ro']);
  const post=async (url,body,session=owner,sendSecret=true)=>{
    for(let i=0;i<60;i++){
      try{return await fetch(url,{method:'POST',headers:{...(sendSecret?{'x-ingest-secret':secret}:{}),
        ...(session?{Authorization:'Bearer '+session.access_token}:{}),
        ...(body===undefined?{}:{'content-type':'application/json'})},body:JSON.stringify(body)});}
      catch{await pause(200);}
    }
    throw Error('Edge no disponible');
  };
  const assertError=async(url,body,status,error)=>{
    const response=await post(url,body);
    assert.equal(response.status,status);
    assert.deepEqual(await response.json(),{error});
  };
  const disabled=startEdge('edge-off',edgeEnv);
  await assertError(disabled,undefined,503,'ingestion_disabled');
  await assertError(disabled,{saleIds:[ids.own]},503,'ingestion_disabled');
  const edge=startEdge('edge',{...edgeEnv,NAVE_VENTAS_INGEST_ENABLED:'true'});
  let gateway;
  if(isolated){
    const issuer=JSON.parse(Buffer.from(owner.access_token.split('.')[1],'base64url')).iss;
    const config={
      _format_version:'2.1',
      consumers:[{username:'fixture-auth',jwt_secrets:[{key:issuer,secret,algorithm:'HS256'}]}],
      services:[
        {name:'off',url:'http://'+tag+'-edge-off:9000',routes:[{paths:['/functions/v1/sync-app-control-sales']}]},
        {name:'on',url:'http://'+tag+'-edge:9000',routes:[{paths:['/fixture-enabled']}]}
      ],
      plugins:[{name:'jwt',config:{key_claim_name:'iss',claims_to_verify:['exp']}}]
    };
    const configFile=join(temp,'kong.json');
    writeFileSync(configFile,JSON.stringify(config));
    gateway=service('gateway','public.ecr.aws/supabase/kong:2.8.1',8000,{
      KONG_DATABASE:'off',KONG_DECLARATIVE_CONFIG:'/test/kong.json',KONG_PLUGINS:'bundled'
    },[],['-v',temp+':/test:ro']);
    const url=gateway+'/functions/v1/sync-app-control-sales';
    const anonymous=await post(url,undefined,null,false);
    assert.equal(anonymous.status,401);
    assert.match(anonymous.headers.get('server')??'',/kong/i);
    const forbidden=await post(url,undefined,other,false);
    assert.equal(forbidden.status,403,await forbidden.clone().text());
    assert.deepEqual(await forbidden.json(),{error:'forbidden'});
    const off=await post(url,undefined,owner,false);
    assert.equal(off.status,503);
    assert.deepEqual(await off.json(),{error:'ingestion_disabled'});
    const noSecret=await post(gateway+'/fixture-enabled',undefined,owner,false);
    assert.equal(noSecret.status,401);
    assert.deepEqual(await noSecret.json(),{error:'unauthorized'});
    assert.equal(n,0);
    assert.equal((await db.query('select count(*) from public.source_sync_runs')).rows[0].count,'0');
    console.log('Kong + Supabase Auth + Edge: 401 anónimo, 403 ajeno, 503 operador sin secreto, 401 habilitada sin secreto, cero corridas y consultas.');
  }
  await assertError(edge,undefined,400,'invalid_sale_batch');
  await assertError(edge,{},400,'invalid_sale_batch');
  await assertError(edge,{saleIds:[ids.own,ids.own.toUpperCase()]},400,'invalid_sale_batch');
  assert.equal(n,0);
  assert.equal((await db.query('select count(*) from public.source_sync_runs')).rows[0].count,'0');
  console.log('Ingesta deshabilitada y listas inválidas: sin consulta al productor ni corrida.');
  const sync=async(saleIds=[ids.own,ids.other,ids.error],status=200)=>{
    const response=await post(edge,{saleIds});
    const result=await response.json();
    assert.equal(response.status,status,JSON.stringify(result));
    return result;
  };
  const receiptRows = async run => (await db.query(
    "select external_id, operation_id from public.app_control_sale_receipts where run_id=$1 order by external_id",[run.runId]
  )).rows;
  const errors = async run => (await db.query(
    "select error_code,source_key,source_sheet_row from public.source_sync_errors where run_id=$1 order by error_code",[run.runId]
  )).rows;
  const prefix = 'app_control_operaciones:id_ventas:';
  const first=await sync();assert.equal(first.synchronized,3);
  const firstReceipts=await receiptRows(first);
  assert.equal(first.received,3);
  assert.deepEqual(firstReceipts.map(row=>row.external_id),[ids.own,ids.other,ids.error].map(id=>prefix+id).sort());
  assert.deepEqual(await errors(first),[]);
  const workerBundle=await build({entryPoints:['cloudflare/worker.ts'],bundle:true,write:false,format:'esm',platform:'node',conditions:['workerd'],metafile:true,external:['node:*','cloudflare:*','pg-native'],target:'es2022'});
  const deps=[...new Set(Object.values(workerBundle.metafile.outputs)[0].imports.map(i=>i.path))].filter(mod=>mod!=='pg-native');
  const requires=deps.map((mod,i)=>"import * as lib"+i+" from "+JSON.stringify(mod.includes(':')?mod:'node:'+mod)+";").join('\n')+
    'const libs={'+deps.map((mod,i)=>JSON.stringify(mod)+':lib'+i).join(',')+'};const require=name=>{if(!libs[name])throw Error("Optional module unavailable");return libs[name].default??libs[name];};';
  const view=await build({
    stdin:{contents:"import React from 'react';import {createRoot} from 'react-dom/client';import {PresentationSaleSelector} from './src/components/operations/PresentationSaleSelector';import {PresentationIngestionDiagnostic} from './src/components/operations/PresentationIngestionDiagnostic';createRoot(document.getElementById('root')).render(React.createElement(location.pathname==='/diagnostic' ? PresentationIngestionDiagnostic : PresentationSaleSelector,{initialId:new URLSearchParams(location.search).get('operation') ?? undefined}));",resolveDir:process.cwd()},
    bundle:true,write:false,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'session-fixture',setup(b){
      b.onResolve({filter:/auth\/AuthProvider$/},()=>({path:'session',namespace:'fixture'}));
      b.onResolve({filter:/auth\/supabase$/},()=>({path:'supabase',namespace:'fixture'}));
      b.onLoad({filter:/^supabase$/,namespace:'fixture'},()=>({contents:"export const getSupabaseClient=async()=>({auth:{getSession:async()=>({data:{session:JSON.parse(window.name)}})}})"}));
      b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:"export const useAuth=()=>({session:JSON.parse(window.name)})"}));
    }}]
  });
  let diagnosticCalls=0;
  worker=new Miniflare(convertV4MiniflareOptions({modules:true,script:requires+workerBundle.outputFiles[0].text,host:'127.0.0.1',port:0,
    compatibilityDate:'2026-10-30',compatibilityFlags:['nodejs_compat','nodejs_compat_populate_process_env'],
    log:new Log(LogLevel.ERROR),hyperdrives:{HYPERDRIVE:uri(dbAddress)},
    serviceBindings:{ASSETS:req=>new URL(req.url).pathname==='/selector.js'
      ? new Response(view.outputFiles[0].text,{headers:{'Content-Type':'application/javascript'}})
      : new Response('<!doctype html><meta charset="utf-8"><div id="root"></div>',{headers:{'Content-Type':'text/html'}})},
    bindings:{SUPABASE_URL:'http://auth.test',SUPABASE_ANON_KEY:'fixture'},
    outboundService:async req=>{
      if(gateway && new URL(req.url).pathname==='/functions/v1/sync-app-control-sales'){
        assert.equal(new URL(req.url).origin,'http://auth.test');
        diagnosticCalls++;
        assert.equal(req.method,'POST');
        assert.equal(req.headers.get('x-ingest-secret'),null);
        assert.equal(await req.text(),'');
        return fetch(gateway+'/functions/v1/sync-app-control-sales',{
          method:'POST',headers:{Authorization:req.headers.get('authorization')}
        });
      }
      assert.equal(new URL(req.url).pathname,'/auth/v1/user');
      return fetch(auth+'/user',{headers:{Authorization:req.headers.get('authorization')}});
    }}));
  const api=new URL('/api/presentation-sales',await worker.ready);
  if(gateway && !documentFlow){
    const path=new URL('/api/presentation-ingestion-diagnostic',api);
    const check=(session,body)=>fetch(path,{method:'POST',headers:{
      ...(session ? {Authorization:'Bearer '+session.access_token} : {}),
      ...(body ? {'content-type':'application/json'} : {})
    },body});
    const count=async()=>(await db.query('select count(*) from public.source_sync_runs')).rows[0].count;
    const before=await count();
    assert.equal((await check(null)).status,401);
    assert.equal((await check(other)).status,403);
    await db.query("update public.profiles set role='admin' where id=$1",[owner.user.id]);
    try {
      assert.equal((await check(owner,'{}')).status,400);
      const response=await check(owner);
      assert.equal(response.status,503,await response.clone().text());
      assert.deepEqual(await response.json(),{error:'ingestion_disabled'});
      await db.query("alter type public.app_role add value if not exists 'direccion'");
      await db.query("update public.profiles set role='direccion' where id=$1",[owner.user.id]);
      const callsBeforeClick=diagnosticCalls;
      const exportsBeforeClick=n;
      await openSelector(api.origin,owner);
      assert.equal(diagnosticCalls-callsBeforeClick,1);
      assert.equal(n,exportsBeforeClick);
      assert.equal(await count(),before);
      console.log('Chrome Dirección: un POST vacío, 503 visible sin credenciales, delta cero de corridas y consultas.');
    } finally {
      await db.query("update public.profiles set role='supervisor' where id=$1",[owner.user.id]);
    }
    assert.equal(await count(),before);
    console.log('Diagnóstico Worker → Kong → Edge: 401/403/400/503 y delta cero; POST vacío sin secreto.');
  }
  const get=(session,id)=>fetch(api+(id?'?id='+id:''),{headers:session?{Authorization:'Bearer '+session.access_token}:{}});
  const persistedSale = async id => (await db.query(
    'select external_id, operation_date::text, seller_id, team_id from public.sales_operations where id=$1', [id]
  )).rows[0];
  const snapshot=async()=>JSON.stringify((await db.query("select (select jsonb_agg(to_jsonb(s) order by id) from public.sales_operations s) as sales,(select jsonb_agg(to_jsonb(d)) from public.commercial_documents d) as documents,(select jsonb_agg(to_jsonb(r)) from public.scoring_records r) as scoring")).rows);
  const before=await snapshot();
  assert.equal((await get(null)).status,401);
  const list=async(session)=>{const r=await get(session);assert.equal(r.status,200);return (await r.json()).data;};
  const ownRows=await list(owner);
  const own=ownRows.find(r=>r.external_id.endsWith(ids.own));assert.ok(own);assert.equal(ownRows.length,2);
  if(documentFlow){
    await db.query(read('supabase/migrations/20261223204734_op_cantadas_source_projection.sql').split(';')[0]);
    const document=new URL(api.pathname+'/documents',api);
    const front=new URL(api.pathname+'/contract-front',api);
    const confirm=new URL(api.pathname+'/confirm',api);
    const authorization={Authorization:'Bearer '+owner.access_token};
    const json={...authorization,'Content-Type':'application/json'};
    const target=(url,kind)=>{const u=new URL(url);u.searchParams.set('id',own.id);if(kind)u.searchParams.set('kind',kind);return u;};
    const details=async()=> (await (await fetch(target(api),{headers:authorization})).json()).data;
    await db.query("update public.sales_operations set cantada_source=jsonb_build_object('fields',jsonb_build_object('debit','Sí')) where id=$1",[own.id]);
    const link=await fetch(api,{method:'POST',headers:json,body:JSON.stringify({operationId:own.id})});
    assert.equal(link.status,200);
    const fields={alternatePhone:'',contractPlan:'no_aplica',groupOrder:'',bonus:'sin_bonificaciones',paymentMethod:'efectivo',contractHolder:'Titular sintético',contractNumber:'SX-fixture',documentFields:{usedCar:'No',paymentHolderDiffers:'No'},cashPayments:{amounts:[null,100,null,null],reviewedTotal:100}};
    const save=await fetch(api,{method:'PATCH',headers:json,body:JSON.stringify({operationId:own.id,salesMethod:'hogar',revision:0,salesDetails:fields})});
    assert.equal(save.status,200);
    assert.equal((await details()).sales_method,'hogar');
    let revision=1;
    const pdf=await PDFDocument.create();pdf.addPage([310,500]);pdf.addPage([600,800]);
    const bytes=await pdf.save();
    const upload=async(url,body)=>fetch(url,{method:'PUT',headers:{...authorization,'Content-Type':'application/pdf','If-Match':'"'+revision+'"'},body});
    const first=await upload(target(front),bytes);assert.equal(first.status,200);revision=(await first.json()).revision;
    const downloaded=await fetch(target(front),{headers:authorization});assert.equal(downloaded.status,200);
    const stored=await PDFDocument.load(await downloaded.arrayBuffer());
    assert.equal(stored.getPageCount(),1);assert.equal(stored.getPage(0).getWidth(),310);
    const confirmedList=new URL(api);confirmedList.searchParams.set('view','confirmed');
    const list=async()=> (await (await fetch(confirmedList,{headers:authorization})).json()).data;
    assert.deepEqual(await list(),[]);
    const submit=rev=>fetch(confirm,{method:'POST',headers:json,body:JSON.stringify({operationId:own.id,revision:rev})});
    assert.equal((await submit(revision)).status,422);
    for(const kind of ['dni_front','dni_back','secured_delivery','payment_card','email_confirmation','debit_authorization','debit_holder_front','debit_holder_back','debit_payment_proof']){
      const result=await upload(target(document,kind),bytes);
      assert.equal(result.status,200,`adjunto ${kind}: ${await result.clone().text()}`);revision=(await result.json()).revision;
    }
    assert.equal((await fetch(target(document,'dni_front'),{headers:{Authorization:'Bearer '+other.access_token}})).status,404);
    assert.equal((await submit(revision-1)).status,409);
    const replaceFixture=process.argv.includes('--upload-retry') ? join(temp,'adjunto-sintetico.pdf') : undefined;
    if(replaceFixture) writeFileSync(replaceFixture,bytes);
    await openSelector(api.origin,owner,own.id,true,replaceFixture ? async()=> {
      await db.query('update presentation_drafts set sales_minute_revision=sales_minute_revision+1 where operation_id=$1',[own.id]);
      return replaceFixture;
    } : undefined);
    if(replaceFixture) revision += 3;
    const replay=await submit(revision);assert.equal(replay.status,200);
    const items=await list();assert.equal(items.length,1);assert.equal(items[0].id,own.id);assert.ok(items[0].client_name);
    assert.equal((await db.query('select count(*) from public.presentation_confirmations')).rows[0].count,'1');
    console.log('Document flow: SQL real, Worker, primera página, revisión, confirmación en Chrome y reintento OK.');
  } else {
  const detail=async()=>{const r=await get(owner,own.id);assert.equal(r.status,200);return (await r.json()).data;};
  assert.equal((await detail()).subscription_number,null);
  assert.equal((await get(other,own.id)).status,404);
  const [otherSale, ...extraSales] = await list(other);
  assert.equal(extraSales.length,0);
  assert.ok(otherSale);
  const expectedSale = (id, team) => ({
    external_id: 'app_control_operaciones:id_ventas:' + id, operation_date: '2026-11-24', ...roster[team]
  });
  const expectedOwnSale = expectedSale(ids.own,0);
  assert.deepEqual(await persistedSale(own.id),expectedOwnSale);
  assert.deepEqual(await persistedSale(otherSale.id),expectedSale(ids.other,1));
  assert.equal((await snapshot()),before);
  const second=await sync();
  const expectedReceipts=firstReceipts.filter(row=>row.external_id!==prefix+ids.error);
  assert.equal(second.synchronized,2);
  assert.deepEqual(await receiptRows(second),expectedReceipts);
  assert.deepEqual(await errors(second),[{error_code:'unresolved_roster_reference',source_key:prefix+ids.error,source_sheet_row:null}]);
  assert.equal((await list(owner)).length,1);
  const third=await sync();
  assert.deepEqual(await receiptRows(third),expectedReceipts);
  assert.deepEqual(await errors(third),await errors(second));
  // Equal timestamps fail closed; a strictly older error does not hide an accepted sale.
  const rejectedKey=prefix+ids.error;
  const setErrorAge=offset=>db.query(
    'update public.source_sync_errors err set created_at=sale.source_updated_at + $1::interval from public.sales_operations sale where sale.external_id=$2 and err.source_key=$2',
    [offset,rejectedKey]
  );
  await setErrorAge('0 seconds');
  assert.ok(!(await list(owner)).some(row=>row.external_id===rejectedKey));
  await setErrorAge('-1 microsecond');
  assert.ok((await list(owner)).some(row=>row.external_id===rejectedKey));
  await setErrorAge('1 microsecond');
  assert.ok(!(await list(owner)).some(row=>row.external_id===rejectedKey));
  const invalidBatch=await sync([ids.own,ids.bad],502);
  assert.equal(invalidBatch.error,'invalid_sale_batch');
  assert.deepEqual(await receiptRows(invalidBatch),[]);
  assert.deepEqual(await errors(invalidBatch),[{error_code:'invalid_sale_batch',source_key:null,source_sheet_row:null}]);
  const after=await snapshot(); assert.equal((await detail()).subscription_number,'SX-123');
  assert.equal((await get(owner,otherSale.id)).status,404);
  const secondDetail = (await (await get(other,otherSale.id)).json()).data;
  assert.equal(secondDetail.subscription_number,'SX-123');
  assert.equal(secondDetail.client_name,'Otro cliente sintético');
  assert.notEqual(otherSale.id,own.id);
  assert.equal((await list(owner))[0].id,own.id);
  assert.deepEqual(await persistedSale(own.id),expectedOwnSale);
  assert.equal((await db.query('select count(*) from public.sales_operations')).rows[0].count,'4');
  console.log('Conciliación HTTP: allowlist, UUID, recibos por corrida, rechazos y lote inválido verificados.');
  await openSelector(api.origin,owner,ids.own);
  assert.deepEqual((await db.query('select operation_id from public.presentation_drafts')).rows,[{operation_id:own.id}]);
  // Leave creation for the independent HTTP/concurrency case below.
  await db.query('delete from public.presentation_drafts where operation_id=$1',[own.id]);
  assert.equal(await snapshot(),after);

  const create = (session, seller, team, subscription, client='Alta sintética') => fetch(new URL('/api/operations',api), {
    method:'POST',headers:{'content-type':'application/json',...(session ? {Authorization:'Bearer '+session.access_token} : {})},
    body:JSON.stringify({action:'create',seller_id:seller,team_id:team,subscription_number:subscription,
      operation_date:'2026-11-24',client_name:client,brand:'Prueba'})
  });
  assert.equal((await create(null,roster[0].seller_id,roster[0].team_id,'SX-NUEVA')).status,401);
  assert.equal((await create(owner,roster[1].seller_id,roster[1].team_id,'SX-NUEVA')).status,403);
  assert.equal((await create(owner,roster[1].seller_id,roster[0].team_id,'SX-NUEVA')).status,403);
  const unlinked = await db.query("insert into public.sellers(full_name,team_id,hire_date) values('Sin Legajo',$1,current_date) returning id",[roster[0].team_id]);
  assert.equal((await create(owner,unlinked.rows[0].id,roster[0].team_id,'SX-NUEVA')).status,403);
  await db.query('update public.staff_members set active = false where id = (select staff_member_id from public.sellers where id = $1)',[roster[0].seller_id]);
  assert.equal((await create(owner,roster[0].seller_id,roster[0].team_id,'SX-NUEVA')).status,403);
  await db.query('update public.staff_members set active = true where id = (select staff_member_id from public.sellers where id = $1)',[roster[0].seller_id]);
  const noProfile = await login('sin-perfil');
  assert.equal((await create(noProfile,roster[0].seller_id,roster[0].team_id,'SX-NUEVA')).status,403);
  assert.equal((await create(owner,roster[0].seller_id,roster[0].team_id,'')).status,400);
  const manualResponse = await create(owner,roster[0].seller_id,roster[0].team_id,'SX-NUEVA');
  assert.equal(manualResponse.status,201);
  const { operation } = await manualResponse.json();
  assert.equal(operation.seller_id,roster[0].seller_id);
  assert.equal(operation.team_id,roster[0].team_id);
  assert.equal((await create(owner,roster[0].seller_id,roster[0].team_id,'SX-123',' CLIENTE   sintético ')).status,400);
  assert.equal((await create(owner,roster[0].seller_id,roster[0].team_id,'  sx-nueva  ')).status,400);
  assert.equal((await db.query('select count(*) from public.sales_operations')).rows[0].count,'5');
  const admin = await login('administracion');
  await db.query("insert into public.profiles(id,full_name,role) values($1,'Administración sintética','admin')",[admin.user.id]);
  const link=(session,body)=>fetch(api,{
    method:'POST',headers:{'content-type':'application/json',...(session?{Authorization:'Bearer '+session.access_token}:{})},
    body:JSON.stringify(body)
  });
  const selection={operationId:own.id};
  assert.equal((await detail()).cash_seller_name,null);
  assert.equal((await link(null,selection)).status,401);
  assert.equal((await link(admin,selection)).status,403);
  assert.equal((await link(other,selection)).status,404);
  assert.equal((await link(owner,{operationId:operation.id})).status,404);
  assert.equal((await link(owner,{...selection,sellerStaffMemberId:randomUUID()})).status,400);
  const sellerStaff=(await db.query('select staff_member_id from public.sellers where id=$1',[roster[0].seller_id])).rows[0].staff_member_id;
  await db.query('update public.staff_members set active=false where id=$1',[sellerStaff]);
  assert.equal((await link(owner,selection)).status,404);
  await db.query('update public.staff_members set active=true where id=$1',[sellerStaff]);
  const simultaneous = await Promise.all([link(owner,selection),link(owner,selection)]);
  for(const response of simultaneous) assert.equal(response.status,200);
  const [firstDraft,secondDraft]=await Promise.all(simultaneous.map(result=>result.json()));
  assert.deepEqual(firstDraft,secondDraft);
  assert.equal(firstDraft.data.operation_id,own.id);
  assert.equal(firstDraft.data.seller_staff_member_id,sellerStaff);
  assert.equal((await detail()).cash_seller_name,'Vendedor 0');
  assert.equal((await get(other,own.id)).status,404);
  assert.deepEqual((await db.query('select operation_id,seller_staff_member_id,created_by from public.presentation_drafts')).rows,[
    {operation_id:own.id,seller_staff_member_id:sellerStaff,created_by:owner.user.id}
  ]);
  assert.equal((await link(other,selection)).status,404);
  assert.equal((await db.query('select count(*) from public.scoring_records')).rows[0].count,'0');
  assert.equal((await db.query("select has_table_privilege('authenticated','public.presentation_drafts','SELECT') as allowed")).rows[0].allowed,false);
  const saveMinute=(session,body)=>fetch(api,{method:'PATCH',headers:{
    'content-type':'application/json',...(session?{Authorization:'Bearer '+session.access_token}:{})
  },body:JSON.stringify(body)});
  const minute={operationId:own.id,salesMethod:'presencial',revision:0};
  assert.equal((await saveMinute(null,minute)).status,401);
  assert.equal((await saveMinute(admin,minute)).status,403);
  assert.equal((await saveMinute(other,minute)).status,404);
  assert.equal((await saveMinute(owner,{...minute,salesMethod:'otro'})).status,400);
  assert.equal((await saveMinute(owner,minute)).status,200);
  assert.equal((await saveMinute(owner,{...minute,salesMethod:'hogar'})).status,409);
  assert.equal((await detail()).sales_method,'presencial');
  assert.equal((await detail()).sales_minute_revision,1);
  console.log('Borrador: vínculo a Legajo, autorizaciones e idempotencia concurrente verificados.');
  const auditOperation = session => fetch(new URL('/api/operations',api), {
    method:'POST',headers:{'content-type':'application/json',Authorization:'Bearer '+session.access_token},
    body:JSON.stringify({action:'audit',operation_id:operation.id,status:'approved',notes:'Auditoría sintética'})
  });
  assert.equal((await auditOperation(owner)).status,403);
  const auditResponse = await auditOperation(admin);
  assert.equal(auditResponse.status,200);
  const auditableOperation = (await auditResponse.json()).operation;
  assert.equal(auditableOperation.scoring_status,'approved');
  assert.equal(auditableOperation.status,'apto_fabrica');
  assert.deepEqual((await db.query('select status,source_row from public.scoring_records where operation_id=$1',[operation.id])).rows,[
    {status:'approved',source_row:{source:'nave-planes-web',audited_by:admin.user.id}}
  ]);
  assert.equal((await list(owner))[0].id,own.id);
  console.log('OK: Edge HTTP → PostgREST → PostgreSQL → Worker HTTP, dos sesiones GoTrue, reintentos y detalle.');
  }
} finally {
  producer?.close();
  await worker?.dispose().catch(() => undefined);
  if(created && !isolated)docker('exec',postgres,'dropdb','--force','-U','postgres',tag);
  for(const c of containers.reverse())docker('rm','-f',c);
  if(networkCreated)docker('network','rm',network);
  await db?.end();
  assert.equal(dirname(resolve(temp)),resolve(tmpdir()));
  rmSync(temp,{recursive:true,force:true,maxRetries:10,retryDelay:250});
}


async function openSelector(origin,session,id,documentFlow=false,advanceRevision) {
  const profile=join(temp,id?'browser':'browser-diagnostic');
  const chrome=spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    ['--headless','--disable-gpu','--no-first-run','--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],
    {windowsHide:true,stdio:'ignore'});
  let ws;
  try {
    let port;
    for(let i=0;i<160 && !port;i++){try{port=read(join(profile,'DevToolsActivePort')).split('\n')[0].trim();}catch{await pause(150);}}
    assert.ok(port,'Chrome de prueba no inició');
    const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
    ws=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);
    await new Promise((ok,fail)=>{ws.onopen=ok;ws.onerror=fail;});
    let seq=0;const pending=new Map();
    ws.onmessage=({data})=>{const msg=JSON.parse(data);if(pending.has(msg.id)){pending.get(msg.id)(msg);pending.delete(msg.id);}};
    const command=(method,params)=>new Promise(ok=>{pending.set(++seq,ok);ws.send(JSON.stringify({id:seq,method,params}));});
    await command('Page.enable',{});
    await command('Runtime.enable',{});
    await command('Page.navigate',{url:origin+(id?'/selector':'/diagnostic')});
    async function waitFor(expression) {
      for(let i=0;i<120;i++){
        const r=await command('Runtime.evaluate',{expression,returnByValue:true});
        if(r.result?.result?.value)return;await pause(200);
      }
      const state=await command('Runtime.evaluate',{expression:"JSON.stringify({path:location.pathname,root:!!document.querySelector('#root'),text:document.body.innerText.slice(0,180)})",returnByValue:true});
      throw Error('Selector no alcanzó el estado esperado: '+state.result?.result?.value);
    }
    await waitFor("location.origin==="+JSON.stringify(origin)+" && !!document.querySelector('#root')");
    const credentials=JSON.stringify({user:{id:session.user.id},access_token:session.access_token});
    if(!id){
    const mounted=await command('Runtime.evaluate',{
      expression:'window.name='+JSON.stringify(credentials)+";const script=document.createElement('script');script.src='/selector.js';document.body.appendChild(script);true",
      returnByValue:true
    });
    assert.equal(mounted.result?.result?.value,true);
      await waitFor("document.querySelector('button')?.textContent.includes('Verificar que la ingesta')");
      await command('Runtime.evaluate',{expression:"document.querySelector('button').click()"});
      await waitFor("document.querySelector('[role=status]')?.textContent==='HTTP 503 · ingestion_disabled'");
      const visible=await command('Runtime.evaluate',{
        expression:"!document.documentElement.outerHTML.includes(JSON.parse(window.name).access_token) && !document.body.innerText.includes('x-ingest-secret')",
        returnByValue:true
      });
      assert.equal(visible.result?.result?.value,true);
      return;
    }
    const evaluate = expression => command('Runtime.evaluate',{expression,returnByValue:true});
    const mount = async () => {
      const mounted = await evaluate('window.name='+JSON.stringify(credentials)+
        ";const script=document.createElement('script');script.src='/selector.js';document.body.appendChild(script);true");
      assert.equal(mounted.result?.result?.value,true);
      await waitFor("Array.from(document.querySelectorAll('button')).some(b=>b.textContent.includes("+JSON.stringify(id)+")&&(b.click(),true))");
      await waitFor("document.querySelector('section[aria-label]')?.textContent.includes('SX-123')");
    };
    if(documentFlow){
      await command('Page.navigate',{url:origin+'/selector?operation='+encodeURIComponent(id)});
      await waitFor("location.search.startsWith('?operation=') && !!document.querySelector('#root')");
      await evaluate('window.name='+JSON.stringify(credentials)+";const script=document.createElement('script');script.src='/selector.js';document.body.appendChild(script);true");
      await waitFor("document.getElementById('sales-minute-method')?.value==='hogar'");
      await waitFor("document.querySelector('progress')?.value===100");
      await waitFor("document.querySelector('[aria-label=\"Ver DNI frente\"]') !== null");
      await waitFor("document.querySelector('[aria-label=\"Reemplazar Suscripción (PDF)\"]') !== null");
      await waitFor("!document.body.textContent.includes('Ningún archivo seleccionado')");

      if(advanceRevision){
        const file=await advanceRevision();
        async function replaceFile(label){
          const {result:{root}}=await command('DOM.getDocument');
          const {result:{nodeId}}=await command('DOM.querySelector',{nodeId:root.nodeId,selector:'input[aria-label="Reemplazar '+label+'"]'});
          assert.ok(nodeId);
          await command('DOM.setFileInputFiles',{nodeId,files:[file]});
        }
        await replaceFile('DNI dorso');
        await waitFor("document.body.innerText.includes('Adjunto guardado.')");
        await replaceFile('DNI frente');
        await waitFor("document.body.innerText.includes('Adjunto guardado.')");
        console.log('Carga: conflicto real localizado y reemplazo exitoso al reintentar.');
      }
      await waitFor("Array.from(document.querySelectorAll('button')).some(b=>b.textContent.trim()==='Confirmar en NAVE.Plan'&&!b.disabled)");
      await evaluate("Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='Confirmar en NAVE.Plan').click()");
      await waitFor("document.body.textContent.includes('Confirmación interna registrada.') && document.querySelector('details:last-of-type li') !== null");
      return;
    }
    const draftButton = "Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Crear borrador')";
    await mount();
    await waitFor(draftButton + ' !== undefined');
    const intercepted = await evaluate(`
      window.draftPosts=0;
      window.nativeFetch=window.fetch.bind(window);
      window.fetch=async (url,init)=>{
        if(init?.method!=='POST') return window.nativeFetch(url,init);
        if(++window.draftPosts===1) return new Response('{}',{status:503});
        await new Promise(resolve=>{window.releaseDraft=resolve});
        return window.nativeFetch(url,init);
      };
      true
    `);
    assert.equal(intercepted.result?.result?.value,true);
    await evaluate(draftButton + '.click()');
    await waitFor("document.body.textContent.includes('No se pudo guardar el borrador')");
    await evaluate('(() => {const button='+draftButton+';button.click();button.click();return true})()');
    await waitFor("window.draftPosts===2 && Array.from(document.querySelectorAll('button')).some(b=>b.disabled&&b.textContent.includes('Guardando borrador'))");
    await evaluate('window.releaseDraft()');
    await waitFor("document.body.textContent.includes('Borrador vinculado a la cantada.')");
    const postCount = await evaluate('window.draftPosts');
    assert.equal(postCount.result?.result?.value,2);
    await waitFor("document.getElementById('sales-minute-title')?.textContent.includes('Minuta de Ventas')");
    await evaluate(`(() => {
      const select=document.getElementById('sales-minute-method');
      select.value='hogar';
      select.dispatchEvent(new Event('change',{bubbles:true}));
      return true;
    })()`);
    await evaluate("document.querySelector('form[aria-labelledby=sales-minute-title]').requestSubmit()");
    await waitFor("document.body.textContent.includes('Minuta guardada.')");
    await command('Page.navigate',{url:origin+'/selector?reopened=1'});
    await waitFor("location.search==='?reopened=1' && !!document.querySelector('#root')");
    await mount();
    await waitFor("document.body.textContent.includes('Borrador vinculado a la cantada.')");
    await waitFor("document.getElementById('sales-minute-method')?.value==='hogar'");
    await waitFor("document.body.textContent.includes('Revisión guardada.')");
    const actionAfterReopen = await evaluate(draftButton + ' === undefined');
    assert.equal(actionAfterReopen.result?.result?.value,true);
    console.log('Selector React: error y reintento, doble clic y borrador recuperado en Chrome aislado.');
  } finally {
    ws?.close();chrome.kill();
    if(chrome.exitCode===null)await Promise.race([new Promise(ok=>chrome.once('exit',ok)),pause(3000)]);
  }
}
