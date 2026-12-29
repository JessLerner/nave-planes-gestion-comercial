import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import worker from '../../cloudflare/worker';

test('Fox: el Worker admite sólo la credencial habilitada y mantiene aisladas las otras APIs', async () => {
  const token = 'A'.repeat(43);
  const credential = 'FoxConnector qa-test.' + token;
  const dummyEnvironment = {
    ASSETS: {fetch: async () => new Response(null, {status:404})},
    DATABASE_URL: 'postgres://127.0.0.1/unused',
    FOX_CONNECTOR_DEVICES: JSON.stringify({'qa-test': createHash('sha256').update(token).digest('hex')}),
  };
  const request = (path: string, authorization: string, method = 'GET') => new Request(
    'https://example.invalid' + path,
    {method, headers: {authorization, 'Content-Type':'application/json'}, ...(method === 'POST' ? {body:'{}'} : {})},
  );
  const path = '/api/fox-connector';
  assert.equal((await worker.fetch(request(path, credential), dummyEnvironment)).status, 200);
  assert.equal((await worker.fetch(request(path, 'FoxConnector qa-test.' + 'B'.repeat(43)), dummyEnvironment)).status, 401);
  assert.equal((await worker.fetch(request(path, credential), {...dummyEnvironment, FOX_CONNECTOR_DEVICES:'{}'})).status, 401);
  assert.equal((await worker.fetch(request('/api/fox-leads-metrics', credential), dummyEnvironment)).status, 401);
  assert.equal((await worker.fetch(request(path, credential, 'POST'), dummyEnvironment)).status, 400);
  assert.equal((await worker.fetch(request(path + '?attemptId=x&autoDay=2026-12-26', credential), dummyEnvironment)).status, 400);
});

test('Fox: el dispositivo registra un XLS a las 00:39 y recupera su comprobante sin sesión', async t => {
  const at = '2026-12-26T03:39:05Z';
  t.mock.method(Date, 'now', () => Date.parse(at));
  const {Pool} = await import('pg');
  const token = 'C'.repeat(43);
  const device = 'qa-report';
  const attempt = '0baf2307-2318-4e94-8a86-b921e3ebd5c1';
  const day = '2026-12-26';
  const periodStart = '2026-12-01';
  const periodEnd = '2026-12-31';
  const runId = 'synthetic-run';
  let committed = false;
  let written = 0;
  t.mock.method(Pool.prototype, 'connect', async () => ({
    release() {},
    async query(sql: string, params: unknown[] = []) {
      const statement = sql.trim();
      if (statement.startsWith('select role')) assert.fail('El dispositivo no usa un perfil humano');
      if (statement === 'commit') committed = true;
      if (statement.includes('to_regclass')) return {rows:[{ runs:true, scopes:true }]};
      if (statement.startsWith('insert into public.fox_import_runs')) {
        assert.equal(params[6],null);
        written++;
        return {rows:[{id:runId}]};
      }
      if (statement.startsWith('update public.fox_import_runs')) {
        const receipt = JSON.parse(String(params[3]));
        assert.equal(receipt.connectorDevice,device);
        assert.equal(receipt.connectorAttempt,attempt);
        assert.equal(receipt.autoDay,day);
      }
      return {rows:[]};
    },
  }));
  t.mock.method(Pool.prototype, 'query', async (_sql: string, params: unknown[]) => {
    assert.deepEqual(params,[device,attempt,day,null]);
    return {rows: committed ? [{runId,stored:1,importedAt:at,owned:true}] : []};
  });
  const environment = {
    ASSETS:{fetch:async()=>new Response(null,{status:404})},
    DATABASE_URL:'postgres://127.0.0.1/unused',
    FOX_CONNECTOR_DEVICES:JSON.stringify({[device]:createHash('sha256').update(token).digest('hex')}),
  };
  const headers = {authorization:'FoxConnector '+device+'.'+token,'Content-Type':'application/json'};
  const endpoint = 'https://example.invalid/api/fox-connector';
  const report = Buffer.from('ID,Usuario Gestion\n1001,Prueba Fox\n').toString('base64');
  const imported = await worker.fetch(new Request(endpoint,{method:'POST',headers,body:JSON.stringify({
    base64:report,periodStart,periodEnd,extractedAt:at,autoDay:day,attemptId:attempt,
  })}),environment);
  assert.equal(imported.status,200);
  assert.deepEqual(await imported.json(),{success:true,runId,stored:1});
  const verified = await worker.fetch(new Request(endpoint+'?attemptId='+attempt+'&autoDay='+day,{headers}),environment);
  assert.deepEqual(await verified.json(),{success:true,found:true,runId,stored:1,importedAt:at,alreadyCovered:false});
  assert.equal(written,1);
});
