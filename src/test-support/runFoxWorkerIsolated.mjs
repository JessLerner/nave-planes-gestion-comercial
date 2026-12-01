// Worker, auth and database are local. No report or production resource is used.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { Client } from 'pg';
import { createTestHarness } from 'wrangler';

const target = new URL(process.env.NAVE_TEST_DATABASE_URL || '');
assert.ok(['127.0.0.1', 'localhost'].includes(target.hostname) && target.port === '54322');
assert.match(target.pathname, /^\/nave_fox_test_[a-f0-9]{12}$/);
// Process-wide CPU includes runtime threads as well as request work. This is a
// local approximation, not Cloudflare's per-invocation billed CPU metric.
function runtimeProcesses() {
  if (process.platform !== 'win32') return [];
  const output = execFileSync('powershell', ['-NoProfile','-Command', "@(Get-Process -Name workerd -ErrorAction SilentlyContinue | Select-Object Id,CPU) | ConvertTo-Json -Compress"], {encoding:'utf8',windowsHide:true}).trim();
  if (!output) return [];
  const parsed = JSON.parse(output); return Array.isArray(parsed) ? parsed : [parsed];
}
const initialPids = new Set(runtimeProcesses().map(p => p.Id));
const admin = randomUUID();
const db = new Client({connectionString:target.toString(), ssl:false});
await db.connect();
await db.query('insert into auth.users(id) values($1)', [admin]);
await db.query("insert into public.profiles(id,full_name,role) values($1,'Synthetic Worker admin','admin')", [admin]);
const auth = createServer((req, res) => {
  if (req.url === '/auth/v1/user' && req.headers.authorization === 'Bearer synthetic') {
    res.writeHead(200, {'content-type':'application/json'}); res.end(JSON.stringify({id:admin}));
  } else { res.writeHead(401); res.end(); }
});
await new Promise(resolve => auth.listen(0, '127.0.0.1', resolve));
// The installed workerd supports dates through 2026-10-30. Production uses
// 2026-10-31, so this local run cannot establish exact compatibility parity.
const worker = createTestHarness({workers:[{config:{name:'nave-fox-local-test', main:'cloudflare/worker.ts', compatibility_date:'2026-10-30', compatibility_flags:['nodejs_compat','nodejs_compat_populate_process_env'], vars:{DATABASE_URL:target.toString(), SUPABASE_URL:`http://127.0.0.1:${auth.address().port}`, SUPABASE_ANON_KEY:'synthetic'}}}]});
try {
  await worker.listen();
  const row = i => ({leadId:`test-${i}`,entryDate:'2026-11-01T00:00:00.000Z',managedAt:null,closedAt:null,foxUserName:'Synthetic User',foxUserKey:'synthetic user',foxSupervisorName:'Synthetic Supervisor',foxSupervisorKey:'synthetic supervisor',status:'Sin gestión',source:'Synthetic',channel:'Synthetic',branch:'Synthetic',brand:'Synthetic',closeReason:null,sold:false});
  const body = JSON.stringify({snapshotDate:'2026-11-28',periodStart:'2026-11-01',periodEnd:'2026-11-28',extractedAt:'2026-11-28T12:00:00Z',fileName:'synthetic.xls',fileHash:'c'.repeat(64),leads:Array.from({length:6632},(_,i)=>row(i))});
  const endpoint = '/api/fox-leads-import';
  const unauthorized = await worker.fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},body});
  assert.equal(unauthorized.status,401);
  const before = runtimeProcesses().filter(p => !initialPids.has(p.Id));
  const start = performance.now();
  const response = await worker.fetch(endpoint,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer synthetic'},body});
  const duration = performance.now()-start;
  const after = runtimeProcesses();
  const pairs = before.map(previous => ({previous, current:after.find(p => p.Id === previous.Id)}));
  const cpuMs = pairs.length && pairs.every(({previous,current}) => current && typeof current.CPU === 'number' && typeof previous.CPU === 'number')
    ? Math.round(pairs.reduce((sum,{previous,current}) => sum + current.CPU - previous.CPU,0)*1000) : null;
  const result = await response.json();
  assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.stored,6632);
  const count = await db.query('select count(*)::int n from public.fox_lead_daily_snapshots where import_run_id=$1', [result.runId]);
  assert.equal(count.rows[0].n,6632);
  console.log(JSON.stringify({runtime:'workerd local',compatibilityDate:'2026-10-30',rows:result.stored,bodyBytes:Buffer.byteLength(body),elapsedMs:Math.round(duration),cpuMs,processCount:pairs.length,cpuNote:'CPU total de procesos workerd locales creados durante el arranque; estimación no equivalente a CPU por solicitud en Cloudflare. Duración incluye red y base.'}));
} finally {
  await worker.close();
  await new Promise(resolve => auth.close(resolve));
  await db.end();
}
