import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { Pool } from 'pg';

test('Fox: dos máquinas comparten cobertura ART, sin convertir cargas manuales', t => runScenario(t, 'coverage'));
test('Fox: extracción 07:59 vs 08:00 ART con recepción posterior', t => runScenario(t, 'opening'));

async function runScenario(t: TestContext, scenario: 'coverage' | 'opening') {
  const original = process.env;
  process.env = { POSTGRES_URL:'postgres://localhost/unused', SUPABASE_URL:'https://mock.invalid', SUPABASE_ANON_KEY:'mock' };
  t.after(() => { process.env = original; });
  let now = Date.parse('2026-12-19T10:59:59Z');
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () => Response.json({id:'mock'}));
  let role = 'admin', queue = Promise.resolve(), deletes = 0, crossMidnight = false;
  type Run = {id:string; stored_rows:number; autoDay?:string; extracted_at:string;
    source_file_sha256:string; period_start:string; period_end:string; snapshot_date:string};
  const runs: Run[] = [];
  t.mock.method(Pool.prototype, 'connect', async () => {
    let release: (() => void) | undefined;
    let staged: Run | undefined;
    return {
      release() { release?.(); },
      async query(sql:string, args:string[] = []) {
        const q = sql.trim();
        if (q.startsWith('select role')) return {rows:[{role}]};
        if (q === 'begin') return {};
        if (q.includes('pg_advisory_xact_lock')) {
          assert.match(q,/nave:fox:full-report/);
          const prior = queue;
          let unlock!: () => void;
          queue = new Promise<void>(resolve => { unlock = resolve; });
          await prior;
          release = unlock;
          return {};
        }
        assert.ok(release);
        if (q === 'commit' || q === 'rollback') {
          if (q === 'commit' && staged) runs.push(staged);
          release(); release = undefined;
          return {};
        }
        if (q.includes("summary->>'autoDay'")) {
          assert.match(q,/status='completed'/);
          assert.match(q,/stored_rows > 0/);
          return {rows:runs.filter(r => r.autoDay === args[0] && r.period_start === args[1] && r.period_end === args[2])};
        }
        if (q.includes('to_regclass')) return {rows:[{runs:true,scopes:true}]};
        if (q.startsWith('select id, summary')) return {rows:runs.slice(-1)};
        if (q.startsWith('select import_run_id')) return {rows:[{import_run_id:runs.at(-1)?.id}]};
        if (q.startsWith('delete from public.fox_lead_daily')) deletes++;
        if (q.startsWith('insert into public.fox_import_runs')) {
          staged = {id:String(runs.length+1),stored_rows:0,extracted_at:'',snapshot_date:args[0],
            period_start:args[1],period_end:args[2],source_file_sha256:args[4]};
          return {rows:[staged]};
        }
        if (q.startsWith('update public.fox_import_runs')) {
          const summary = JSON.parse(args[3]);
          Object.assign(staged!, {stored_rows:Number(args[1]),extracted_at:summary.extractedAt,autoDay:summary.autoDay});
          if (crossMidnight) now = Date.parse('2026-12-21T03:00:00Z');
        }
        return {rows:[]};
      }
    };
  });
  const {default: handler} = await import('../../api/fox-leads-import');
  const call = async (extra:Record<string,unknown> = {}) => {
    let code = 0, payload:Record<string,unknown> = {};
    const res = {status(value:number){code=value;return res;},json(value:unknown){payload=value as typeof payload;return res;}};
    await handler({method:'POST',headers:{authorization:'Bearer mock'},body:{
      periodStart:'2026-12-01',periodEnd:'2026-12-31',snapshotDate:'2026-12-31',reportMode:'official_month',
      extractedAt:new Date(now).toISOString(),fileName:'mock.xls',fileHash:'a'.repeat(64),leads:[{leadId:'1'}],...extra
    }},res);
    return {code,payload};
  };
  const auto = {autoDay:'2026-12-19'};
  if (scenario === 'opening') {
    now = Date.parse('2026-12-19T08:15:00-03:00');
    const early = {extractedAt:'2026-12-19T07:59:59-03:00'};
    assert.equal((await call({...auto,...early})).code,409);
    assert.equal(deletes,0);
    assert.equal((await call(early)).code,200);
    assert.equal((await call({...auto,extractedAt:'2026-12-19T11:00:00Z'})).code,200);
    assert.deepEqual(runs.map(r => r.autoDay),[undefined,auto.autoDay]);
    return;
  }
  assert.equal((await call(auto)).code,409);
  now += 1000;
  assert.equal((await call({...auto,extractedAt:'2026-12-19T02:59:59Z'})).code,409);
  assert.equal((await call({...auto,reportMode:'custom'})).code,400);
  assert.equal((await call({autoDay:null})).code,400);
  assert.equal((await call({autoDay:'2026-12-18'})).code,409);
  assert.equal((await call({autoDay:'2026-11-19'})).code,400);
  assert.equal((await call()).code,200);
  assert.equal((await call(auto)).code,409);
  assert.equal(runs[0].autoDay,undefined);
  now += 1000;
  const pair = await Promise.all([call(auto),call({...auto,fileHash:'b'.repeat(64)})]);
  const duplicate = {success:true,alreadyCovered:true,runId:'2',stored:1};
  assert.deepEqual(pair.find(r=>r.payload.alreadyCovered)?.payload,duplicate);
  assert.equal(pair.filter(r=>r.code===200).length,2);
  assert.equal(deletes,2);
  now += 1000;
  assert.equal((await call()).code,200);
  assert.equal((await call()).payload.repeated,true);
  assert.deepEqual((await call(auto)).payload,duplicate);
  role='supervisor';
  assert.equal((await call(auto)).code,403);
  role='admin';
  now=Date.parse('2026-12-20T11:00:00Z');
  crossMidnight=true;
  assert.equal((await call({autoDay:'2026-12-20'})).code,409);
  assert.equal(runs.length,3);
  crossMidnight=false;
  now=Date.parse('2026-12-21T11:00:00Z');
  assert.equal((await call({autoDay:'2026-12-21'})).code,200);
  assert.equal(runs.length,4);
}
