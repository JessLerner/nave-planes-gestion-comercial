import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

test('una manual conciliada reemplaza la evidencia automática y actualiza el mismo marcador diario', async () => {
  const day = '2026-12-02';
  const state: Record<string, unknown> = {
    lastScheduledSuccess: '2026-12-01',
    lastSuccess: {mode:'scheduled', runId:'synthetic-auto', stored:1, at:'2026-12-01T11:00:00Z',
      period:{start:'2026-12-01', end:'2026-12-31'}},
    pendingImport: {confirmationProtocol:2,mode:'manual', scheduledDay:day, periodStart:'2026-12-01',
      periodEnd:'2026-12-31', extractedAt:'2026-12-02T12:00:00Z', reportMode:'official_month'},
  };
  const local = {
    get: async () => ({...state}),
    set: async (patch: Record<string, unknown>) => Object.assign(state, patch),
    remove: async (key: string) => { delete state[key]; },
  };
  const importedAt = '2026-12-02T12:00:10Z';
  const source = readFileSync('extension/fox-connector/sync-core.js', 'utf8');
  const resolve = runInNewContext(source + '; resolvePendingImport', {
    chrome:{storage:{local}}, argentinaDay:()=>day, hasNaveConnection:()=>true,
    checkNaveSession:async()=>({ready:true,autoDaySupported:true}),
    checkPersistedReport:async()=>({found:true, stored:2, importedAt}),
  });
  assert.equal((await resolve()).success, true);
  assert.equal(state.pendingImport, undefined);
  assert.equal(state.lastScheduledSuccess, day);
  const {version} = JSON.parse(readFileSync('extension/fox-connector/manifest.json', 'utf8'));
  assert.deepEqual({...state.lastSuccess as object}, {
    ...(version === '0.1.0' ? {} : {mode:'manual'}), at:importedAt, stored:2, verifiedBy:'cut-metadata',
  });
});
