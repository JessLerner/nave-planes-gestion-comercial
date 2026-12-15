import test from 'node:test';
import assert from 'node:assert/strict';
import { activeDirectory, registerUpload } from './departureTransfers';

test('reintento del directorio descarta la primera página tras fallar la segunda', async () => {
  const rows = Array.from({length:101}, (_,i)=>({id:String(i)}));
  const pages:number[] = [];
  const api = async (path:string) => {
    const page = Number(new URL(path,'https://example.invalid').searchParams.get('page'));
    pages.push(page);
    if (pages.length === 2) throw new Error('fallo de página 2');
    return {data:{page,total:rows.length,rows:rows.slice((page-1)*100,page*100)}};
  };

  await assert.rejects(activeDirectory(api), /fallo de página 2/);
  assert.deepEqual(pages,[1,2]);
  // A changed first page exposes stale rows retained from the failed attempt.
  rows[0] = {id:'nuevo'};
  const recovered = await activeDirectory(api);
  assert.deepEqual(pages,[1,2,1,2]);
  assert.deepEqual(recovered,rows);
});

test('registro fallido reutiliza la carga del borrador', async () => {
  const pending = new Map<string,string>();
  let uploads=0;
  const upload=async ()=>String(++uploads);
  await assert.rejects(registerUpload(pending,'a',upload,async ()=>{throw Error();}),/recuperar/);
  assert.equal(await registerUpload(pending,'a',upload,async path=>assert.equal(path,'1')),'1');
  assert.equal(uploads,1);
  assert.equal(pending.size,0);
});
