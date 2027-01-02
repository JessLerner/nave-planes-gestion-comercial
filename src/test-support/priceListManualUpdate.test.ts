import { Buffer as NodeBuffer } from 'node:buffer';
import { createHmac } from 'node:crypto';
import { authenticatedPriceAppsScript } from '../../api/price-sheet-backup-transport';
import { priceBackupDestination } from '../../api/price-sheet-backup-destination';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { runPriceListUpdate } from '../../api/price-list-manual-update';

test('el modo de prueba despacha el pedido y recupera una copia tras perder la respuesta', async () => {
  const jobId = randomUUID();
  const version = {versionId:randomUUID(),period:'2026-12',snapshotHash:'a'.repeat(64),content:Buffer.from('synthetic')};
  let saved: string | null = null;
  let writes = 0;
  const deps: Parameters<typeof runPriceListUpdate>[2] = {
    async dispatchReader(requested) {
      assert.equal(requested,jobId);
      return {jobId,versions:[version]};
    },
    async invokeWriter(request) {
      if (request.action === 'read') return {contentBase64:saved};
      ++writes;
      saved = request.contentBase64;
      throw new Error('respuesta perdida');
    },
  };
  const first = await runPriceListUpdate(jobId,{kind:'verify'},deps);
  assert.equal(first.state,'verified');
  assert.deepEqual(await runPriceListUpdate(jobId,{kind:'verify'},deps),first);
  assert.equal(writes,1);
});

test('un pedido ajeno o una lectura sin cambios no escriben respaldos', async () => {
  const jobId = randomUUID();
  const invokeWriter = async () => assert.fail('no debe contactar al escritor');
  await assert.rejects(runPriceListUpdate(jobId,{kind:'verify'},{
    dispatchReader:async () => ({jobId:randomUUID(),versions:[]}),invokeWriter,
  }),/no corresponde/);
  assert.equal((await runPriceListUpdate(jobId,{kind:'verify'},{
    dispatchReader:async () => ({jobId,versions:[]}),invokeWriter,
  })).state,'unchanged');
});

test('el transporte verifica respuestas y bytes sin depender de Buffer global', async () => {
  const key = 's'.repeat(40);
  const url = 'https://script.google.com/macros/s/synthetic/exec';
  const path = '2027/01/00000000-0000-4000-8000-000000000001.xlsx';
  const bytes = new Uint8Array([80, 75, 9]);
  const originalFetch = globalThis.fetch;
  const originalBuffer = globalThis.Buffer;
  let stored: string | null = null;
  globalThis.fetch = (async (_url, options) => {
    const {nonce,payload} = JSON.parse(String(options?.body));
    const request = JSON.parse(payload);
    const signed = JSON.stringify(request.action === 'read' ? {contentBase64:stored} : {created:true});
    if (request.action === 'create') stored = request.contentBase64;
    const signature = createHmac('sha256',key).update(['listas-backup-response',nonce,signed].join('\n')).digest('base64url');
    return {status:200,ok:true,json:async()=>({nonce,payload:signed,signature})} as Response;
  }) as typeof fetch;
  Object.defineProperty(globalThis,'Buffer',{value:undefined,configurable:true,writable:true});
  try {
    const destination = priceBackupDestination(authenticatedPriceAppsScript({url,signingKey:key,purpose:'backup'}));
    assert.equal(await destination.read(path),null);
    await destination.createIfAbsent(path,bytes);
    assert.deepEqual(await destination.read(path),NodeBuffer.from(bytes));
  } finally {
    globalThis.Buffer = originalBuffer;
    globalThis.fetch = originalFetch;
  }
});
