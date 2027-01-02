import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const code = readFileSync(new URL('../../apps-script/price-sheet-bridge/Listas.gs',import.meta.url),'utf8');
const jobId = '00000000-0000-4000-8000-000000000001';
const leaseId = '00000000-0000-4000-8000-000000000002';
const key = 'synthetic-ingest-key-only-for-test-123';
type Payload = {action:string;jobId:string;leaseId:string;tabs?:unknown[];error?:true;deliveryRejected?:true};

function execute(rejectDelivery: boolean) {
  const calls:Payload[]=[];
  const ctx = {
    LockService:{getScriptLock:()=>({tryLock:()=>true,releaseLock(){}})},
    PropertiesService:{getScriptProperties:()=>({getProperty:(name:string)=>({
      LISTAS_SHEET_ID:'synthetic',LISTAS_INGEST_URL:'https://receiver.invalid',LISTAS_INGEST_SECRET:key,
    }[name] ?? null)})},
    Utilities:{
      getUuid:()=>leaseId,
      newBlob:(text:string)=>({getBytes:()=>[...Buffer.from(text,'utf8')]}),
      computeHmacSha256Signature:(message:number[],secret:number[])=>{
        assert.ok(Array.isArray(message)&&Array.isArray(secret));
        return createHmac('sha256',Buffer.from(secret)).update(Buffer.from(message)).digest();
      },
      base64EncodeWebSafe:(bytes:Buffer)=>bytes.toString('base64url'),
    },
    UrlFetchApp:{fetch:(_url:string,options:{payload:number[];contentType:string;headers:Record<string,string>})=>{
      assert.ok(Array.isArray(options.payload));
      assert.equal(options.contentType,'application/json; charset=UTF-8');
      const bytes=Buffer.from(options.payload);
      const stamp=options.headers['X-Listas-Time'];
      const signature=createHmac('sha256',key).update(stamp+'\n').update(bytes).digest('base64url');
      assert.equal(options.headers['X-Listas-Signature'],signature);
      const request=JSON.parse(bytes.toString('utf8')) as Payload;
      calls.push(request);
      assert.equal(request.leaseId,leaseId);
      assert.equal(request.jobId,jobId);
      if(request.action==='claim') return {getResponseCode:()=>200,getContentText:()=>JSON.stringify({job:{id:jobId},mode:'draft-only'})};
      if(request.tabs&&rejectDelivery) return {getResponseCode:()=>401};
      return {getResponseCode:()=>200,getContentText:()=> '{}'};
    }},
    console:{log(){}},
    jobId,
  };
  runInNewContext(code+String.raw`
    leerPestanasListas_ = () => ({sheetTitle:'Planes · Ñ',tabs:[{title:'CITROËN',values:[['Cuotás',1]]}]});
    actualizarListas_(jobId);
  `,ctx);
  return calls;
}

test('el lector firma los mismos bytes UTF-8 que transmite, incluidos acentos',()=>{
  const calls=execute(false);
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1].tabs,[{title:'CITROËN',values:[['Cuotás',1]]}]);
});

test('dos rechazos de firma completan el mismo pedido con error autenticado y sin importes',()=>{
  const calls=execute(true);
  assert.equal(calls.length,4);
  assert.deepEqual(calls[3],{sourceId:'synthetic',leaseId,action:'complete',jobId,error:true,deliveryRejected:true});
});
