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
