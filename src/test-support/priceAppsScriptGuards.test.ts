import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createHmac,randomUUID} from 'node:crypto';
import test from 'node:test';

for (const [file,purpose] of [['price-sheet-bridge/Listas.gs','reader'],['price-sheet-backup/Respaldo.gs','backup']]) {
  test(purpose+' bloquea cuerpos sin firma, vencidos o sin configuración antes de acceder a Google', () => {
    let key: string | undefined;
    let googleCalls=0;
    const context = {
      ContentService:{MimeType:{JSON:'json'},createTextOutput:(value:string)=>({setMimeType:()=>JSON.parse(value)})},
      PropertiesService:{getScriptProperties:()=>({getProperty:()=>key})},
      UrlFetchApp:{fetch(){googleCalls++;throw new Error('No debe llamar a Google');}},
      Utilities:{computeHmacSha256Signature:(v:string,k:string)=>createHmac('sha256',k).update(v).digest(),base64EncodeWebSafe:(v:Buffer)=>v.toString('base64url')},
    };
    const code=readFileSync('apps-script/'+file,'utf8');
    const call=(body:unknown)=>runInNewContext(code+'\ndoPost(event)',{...context,event:{postData:{contents:JSON.stringify(body)}}});
    assert.equal(call({}).ok,false);
    const nonce=randomUUID(),payload='{}';
    const sign=(stamp:string,secret:string)=>createHmac('sha256',secret).update(['listas-'+purpose+'-request',stamp,nonce,payload].join('\n')).digest('base64url');
    const secret='fixture-local-01234567890123456789';
    const fresh=String(Date.now());
    assert.equal(call({nonce,payload,stamp:fresh,signature:sign(fresh,secret)}).ok,false);
    key=secret;
    assert.equal(call({nonce,payload,stamp:fresh,signature:'A'.repeat(43)}).ok,false);
    const old=String(Date.now()-120000);
    assert.equal(call({nonce,payload,stamp:old,signature:sign(old,secret)}).ok,false);
    assert.equal(googleCalls,0);
  });
}
