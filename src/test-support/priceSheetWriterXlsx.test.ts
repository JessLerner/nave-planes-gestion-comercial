import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import * as XLSX from 'xlsx';

test('el escritor conserva un XLSX binario por clave y relee el JSON histórico', () => {
  const source = readFileSync(new URL('../../apps-script/price-sheet-backup/Respaldo.gs',import.meta.url),'utf8');
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet([['Modelo','Cuota'],['Sintético',1234.56]]),'Lista');
  const bytes: Buffer = XLSX.write(workbook,{type:'buffer',bookType:'xlsx'});
  const archive = new Map<string,{id:string;mimeType:string;data:Buffer}>();
  let copies = 0;
  const folder = (id:string,parent:string) => ({id,ownedByMe:true,parents:[parent],capabilities:{canAddChildren:true}});
  const run = runInNewContext(source+'\nprocesarRespaldoListas_',{
    PropertiesService:{getScriptProperties:()=>({getProperty:()=> 'root'})},
    LockService:{getScriptLock:()=>({waitLock(){},releaseLock(){}})},
    ScriptApp:{getOAuthToken:()=> 'synthetic'},
    Utilities:{getUuid:()=> 'boundary',newBlob:(s:string)=>({getBytes:()=>[...Buffer.from(s)]}),
      base64Decode:(s:string)=>[...Buffer.from(s,'base64')],
      base64Encode:(b:number[])=>Buffer.from(b).toString('base64')},
    UrlFetchApp:{fetch(raw:string,options:{payload?:string|number[]}) {
      const url=new URL(raw), q=url.searchParams.get('q')??'';
      let json:unknown; let media:Buffer|undefined;
      if(url.pathname.startsWith('/upload/')) {
        const payload=Buffer.from(options.payload as number[]);
        const sections=payload.toString('latin1').split('\r\n--listas_boundary');
        const metadata=JSON.parse(sections[0].split('\r\n\r\n')[1]);
        const offset=sections[1].indexOf('\r\n\r\n')+4;
        const data=Buffer.from(sections[1].slice(offset),'latin1');
        const id='copy-'+(++copies);
        archive.set(metadata.appProperties.listasVersion,{id,mimeType:metadata.mimeType,data});
        json={id};
      } else if(url.pathname.endsWith('/permissions')) {
        json={permissions:[{type:'user',role:'owner'}]};
      } else if(url.searchParams.get('alt')==='media') {
        media=[...archive.values()].find(item=>url.pathname.endsWith('/'+item.id))!.data;
      } else if(q.includes('appProperties')) {
        const key=q.match(/value='([^']+)'/)![1];
        const item=q.startsWith("'month'")?archive.get(key):undefined;
        json={files:item?[{id:item.id,ownedByMe:true,mimeType:item.mimeType}]:[]};
      } else if(q.includes('name=')) {
        json={files:[q.endsWith("name='2026'")?folder('year','root'):folder('month','year')]};
      } else {
        json={...folder('root','drive'),mimeType:'application/vnd.google-apps.folder'};
      }
      return {getResponseCode:()=>200,getContent:()=>[...media!],
        getContentText:()=>media?.toString('utf8')??JSON.stringify(json)};
    }},
  });
  const key='2026/12/00000000-0000-4000-8000-000000000001.xlsx';
  const contentBase64=bytes.toString('base64');
  assert.equal(run({action:'create',key,contentBase64}).created,true);
  assert.equal(run({action:'create',key,contentBase64}).created,false);
  const saved=run({action:'read',key});
  assert.deepEqual(Buffer.from(saved.contentBase64,'base64'),bytes);
  assert.equal(XLSX.read(Buffer.from(saved.contentBase64,'base64')).Sheets.Lista.B2.v,1234.56);
  assert.equal(copies,1);
  const oldKey='2026/12/00000000-0000-4000-8000-000000000002.json';
  archive.set(oldKey,{id:'legacy',mimeType:'application/json',data:Buffer.from(JSON.stringify({contentBase64:'eA=='}))});
  assert.equal(run({action:'read',key:oldKey}).contentBase64,'eA==');
});
