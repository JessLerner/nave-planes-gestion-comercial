import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import * as scoring from './scoring-utils.ts';
import * as atomic from './atomic-batch.ts';

// Execute the actual handler with synthetic in-memory dependencies. This does
// not emulate PostgreSQL transactions, constraints, locking, RLS, or deployment.
function harness({ atomicEnabled = false, rpcError = null } = {}) {
  const runs = [];
  const rows = new Map();
  const rpcCalls = [];
  let failNextUpsert = false;
  const database = { async rpc(name, args) {
    rpcCalls.push({ name, args });
    return rpcError ? { data: null, error: rpcError } : { data: { runId: 'synthetic-run', stored: args.p_records.length, replayed: false }, error: null };
  }, from(table) {
    if (table === 'source_sync_runs') return { insert(payload) {
      return { select() { return { async single() {
        const id = `run-${runs.length + 1}`;
        runs.push({ id, ...payload });
        return { data: { id }, error: null };
      } }; } };
    } };
    assert.equal(table, 'scoring_source_rows');
    return {
      select() {
        const query = {
          eq(_column, brand) { query.brand = brand; return query; },
          async in(column, values) {
            return { data: [...rows.values()].filter((row) => (!query.brand || row.brand === query.brand) && values.includes(row[column])), error: null };
          },
        };
        return query;
      },
      async upsert(payload) {
        if (failNextUpsert) { failNextUpsert = false; return { error: { message: 'synthetic failure' } }; }
        for (const row of payload) rows.set(row.source_key, row);
        return { error: null };
      },
    };
  } };
  const source = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
    .replace(/import \{ createClient \} from [^;]+;/, '')
    .replace(/import \{[\s\S]*?\} from '\.\/scoring-utils\.ts';/, '');
  const js = stripTypeScriptTypes(source, { mode: 'strip' });
  let handle;
  vm.runInNewContext(js, {
    ...scoring, ...atomic, Response, createClient: () => database,
    Deno: { env: { get: (name) => ({ INGEST_SHARED_SECRET: 'synthetic-secret', SUPABASE_URL: 'synthetic', SUPABASE_SERVICE_ROLE_KEY: 'synthetic', SCORING_ATOMIC_ENABLED: atomicEnabled ? 'true' : undefined })[name] }, serve: (fn) => { handle = fn; } },
  });
  return {
    runs, rows, rpcCalls, failNextUpsert: () => { failNextUpsert = true; },
    send: (data) => handle(new Request('https://example.invalid/scoring', { method: 'POST', headers: { 'content-type': 'application/json', 'x-ingest-secret': 'synthetic-secret' }, body: JSON.stringify(data) })),
  };
}

test('synthetic ingestion repeats the identity and preserves literal observed state', async () => {
  const h = harness();
  const batch = { brand: 'Fiat', rows: [{ SX: 'synthetic-1', FECHA: '01/12/2026', ESTADO: 'FALTA DOC' }] };
  assert.equal((await h.send(batch)).status, 200);
  assert.equal((await h.send(batch)).status, 200);
  assert.equal(h.rows.size, 1);
  assert.equal([...h.rows.values()][0].observed_category, 'FALTA DOC');
  assert.equal([...h.rows.values()][0].subscription_number, 'synthetic-1');
  assert.equal([...h.rows.values()][0].source_row.SX, 'synthetic-1');
  assert.equal(h.runs.length, 2); // A retry is not idempotent at run level.
});

const atomicRequest = () => ({ mode: 'atomic', requestId: 'synthetic-request', brand: 'Fiat', sheets: [
  { name: 'A', rows: [{ source: { SX: 'synthetic-1', FECHA: '01/12/2026', ESTADO: 'VENCIDA' }, expectedVersion: null }] },
] });

test('candidate atomic mode defaults to unavailable and does not write', async () => {
  const h = harness();
  assert.equal((await h.send(atomicRequest())).status, 503);
  assert.equal(h.rpcCalls.length, 0);
  assert.equal(h.runs.length, 0);
});

test('candidate atomic mode sends the full validated batch to one RPC', async () => {
  const h = harness({ atomicEnabled: true });
  const response = await h.send(atomicRequest());
  assert.equal(response.status, 200);
  assert.equal(h.rpcCalls.length, 1);
  assert.equal(h.rpcCalls[0].name, 'commit_scoring_batch_candidate');
  assert.equal(h.rpcCalls[0].args.p_records[0].subscription, 'synthetic-1');
  assert.equal(h.rpcCalls[0].args.p_records[0].observedState, 'VENCIDA');
  assert.equal(h.runs.length, 0);
});

test('candidate rejects duplicates before RPC and never falls back on conflicts', async () => {
  const request = atomicRequest();
  request.sheets.push({ name: 'B', rows: [{ source: { SX: 'synthetic-1', FECHA: '02/12/2026' }, expectedVersion: null }] });
  const h = harness({ atomicEnabled: true });
  assert.equal((await h.send(request)).status, 422);
  assert.equal(h.rpcCalls.length, 0);
  const conflict = harness({ atomicEnabled: true, rpcError: { code: '40001', message: 'synthetic private detail' } });
  const response = await conflict.send(atomicRequest());
  assert.equal(response.status, 409);
  assert.equal((await response.text()).includes('synthetic private detail'), false);
  assert.equal(conflict.runs.length, 0);
});

test('a failed synthetic upsert leaves a run and no matching snapshot', async () => {
  const h = harness();
  h.failNextUpsert();
  assert.equal((await h.send({ brand: 'Fiat', rows: [{ SX: 'synthetic-1', FECHA: '01/12/2026' }] })).status, 500);
  assert.equal(h.runs.length, 1);
  assert.equal(h.rows.size, 0);
});

test('reimport overwrites the current snapshot rather than retaining prior values', async () => {
  const h = harness();
  for (const state of ['PENDIENTE', 'APROBADO']) {
    assert.equal((await h.send({ brand: 'Fiat', rows: [{ SX: 'synthetic-1', FECHA: '01/12/2026', ESTADO: state }] })).status, 200);
  }
  assert.equal(h.rows.size, 1);
  assert.equal([...h.rows.values()][0].observed_category, 'APROBADO');
  assert.equal(h.runs.length, 2);
});

test('simultaneous synthetic conflicting imports are both accepted without conflict review', async () => {
  const h = harness();
  const results = await Promise.all(['PENDIENTE', 'APROBADO'].map((state) => h.send({
    brand: 'Fiat', rows: [{ SX: 'synthetic-1', FECHA: '01/12/2026', ESTADO: state }],
  })));
  assert.deepEqual(results.map((response) => response.status), [200, 200]);
  assert.equal(h.runs.length, 2);
  assert.equal(h.rows.size, 1);
  // A Map cannot model transaction isolation or prove which real request wins.
});
