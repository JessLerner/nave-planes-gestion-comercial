import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import worker from '../../cloudflare/worker';

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test('Scoring: Auth after delayed KV read', async t => {
  t.mock.method(Pool.prototype, 'query', async () => ({ rows: [{ id: 'one', role: 'admin' }] }));
  let calls = 0;
  let auth = 'ok';
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(options.redirect, 'manual');
    assert.equal(url, 'https://auth.invalid/auth/v1/user');
    calls++;
    if (auth === 'offline') throw new Error('offline');
    if (auth === 'invalid') return Response.json({});
    if (auth === 'ok' || auth === 'changed') return Response.json({ id: auth === 'ok' ? 'one' : 'two' });
    return new Response(null, {status:Number(auth)});
  });

  for (const [outcome, expected] of [
    ['302',503], ['401',401], ['403',403], ['changed',401], ['offline',503],
    ['503',503], ['429',503], ['invalid',503], ['ok',200]
  ] as const) {
    auth = 'ok';
    calls = 0;
    const started = gate();
    const release = gate();
    const pending = worker.fetch(new Request('https://test.invalid/api/operational-data?view=scoring',
      {headers:{authorization:'Bearer fixture'}}), {
      ASSETS:{fetch:async () => new Response(null,{status:404})},
      DATABASE_URL:'postgres://mock.invalid/test', SUPABASE_URL:'https://auth.invalid',
      SUPABASE_PUBLISHABLE_KEY:'fixture',
      SCORING_SNAPSHOT_KV:{
        async get() {
          started.resolve();
          await release.promise;
          return JSON.stringify({refreshed_at:new Date().toISOString(), rows:[{id:'synthetic-row'}]});
        },
        async put() { throw new Error('unexpected write'); }
      }
    });
    await Promise.race([started.promise, pending.then(() => { throw new Error('KV not reached'); })]);
    const before = calls;
    auth = outcome;
    release.resolve();
    const response = await pending;
    assert.equal(response.status,expected,outcome);
    assert.equal(calls,before+1);
    const body = await response.json() as {data?:{scoring_rows:unknown[]}};
    if (expected === 200) assert.deepEqual(body.data?.scoring_rows,[{id:'synthetic-row'}]);
    else assert.equal(body.data,undefined);
  }
});
