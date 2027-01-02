import assert from 'node:assert/strict';
import test from 'node:test';
import { backupBeforePricePromotion } from '../../api/price-sheet-backup';
import { randomUUID } from 'node:crypto';

const fixture = () => ({
  versionId:randomUUID(), period:'2026-12', snapshotHash:'a'.repeat(64),
  content:new TextEncoder().encode('snapshot sintetico'),
});

test('recupera el respaldo cuando se pierde la respuesta y no vuelve a crear la copia', async () => {
  const copies = new Map<string,Uint8Array>();
  let writes = 0;
  const destination = {
    read:async (key:string) => copies.get(key) ?? null,
    createIfAbsent:async (key:string,bytes:Uint8Array) => {
      writes++;
      copies.set(key,bytes);
      throw new Error('respuesta perdida');
    },
  };
  const version = fixture();
  for (let i=0;i<2;i++) await backupBeforePricePromotion([version],destination,async confirmed => {
    assert.equal(confirmed[0].versionId,version.versionId);
    assert.equal(confirmed[0].snapshotHash,version.snapshotHash);
  });
  assert.equal(writes,1);
});

test('un respaldo erróneo en una marca bloquea la promoción de todo el lote', async () => {
  const batches = [fixture(),fixture()];
  const copies = new Map<string,Uint8Array>([['2026/12/'+batches[1].versionId+'.json',new Uint8Array([0])]]);
  await assert.rejects(backupBeforePricePromotion(batches,{
    read:async key => copies.get(key) ?? null,
    createIfAbsent:async (key,bytes) => { copies.set(key,bytes); },
  },async () => assert.fail('el lote no debe promocionarse')),/no coincide/);
});
