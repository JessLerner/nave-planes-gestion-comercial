// Run ONLY against the explicitly named disposable, network-isolated container.
// Commits synthetic fixtures so the competing transaction can see the winner;
// the entire container and its data must be removed immediately afterwards.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const container = 'nave-scoring-synthetic-test';
const expectedId = process.argv[2];
assert.match(expectedId ?? '', /^[0-9a-f]{64}$/, 'pass the verified disposable container ID');
const inspected = JSON.parse(execFileSync('docker', ['inspect', container], { encoding: 'utf8' }))[0];
assert.equal(inspected.Id, expectedId);
assert.equal(inspected.Config.Image, 'public.ecr.aws/supabase/postgres:17.12.0.002');
assert.equal(inspected.HostConfig.NetworkMode, 'none');
assert.equal(inspected.HostConfig.AutoRemove, true);
assert.equal(inspected.Mounts.length, 0);
function sql(statement) {
  const child = spawn('docker', ['exec', '-i', container, 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-A', '-t', '-v', 'ON_ERROR_STOP=1']);
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  child.stdin.end(`\\set VERBOSITY verbose\n${statement}\n`);
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}
function record(state, version) {
  return JSON.stringify([{ sourceKey: 'scoring:fiat:synthetic-race', subscription: 'synthetic-race', sheet: 'fixture', date: '2026-12-01', observedState: state, expectedVersion: version, source: { SX: 'synthetic-race', ESTADO: state } }]);
}

const seed = await sql(`select public.commit_scoring_batch_candidate('synthetic-seed','fiat','${record('PENDIENTE', null)}'::jsonb)->>'runId';`);
assert.equal(seed.code, 0, seed.stderr);
const version = seed.stdout.trim();
assert.match(version, /^[0-9a-f-]{36}$/);

const winner = sql(`begin; select public.commit_scoring_batch_candidate('synthetic-winner','fiat','${record('APROBADO', version)}'::jsonb); select pg_sleep(6); commit;`);
let locked = false;
for (let i = 0; i < 40; i += 1) {
  const probe = await sql("select count(*) from pg_locks where locktype = 'advisory' and granted;");
  if (probe.code === 0 && Number(probe.stdout.trim()) > 0) { locked = true; break; }
  await delay(100);
}
assert.equal(locked, true, 'winner never acquired its transaction lock');
const competitor = sql(`begin; select public.commit_scoring_batch_candidate('synthetic-loser','fiat','${record('RECHAZADO', version)}'::jsonb); commit;`);
const [won, lost] = await Promise.all([winner, competitor]);
assert.equal(won.code, 0, won.stderr);
assert.notEqual(lost.code, 0, 'competing stale update was accepted');
assert.match(lost.stderr, /40001.*stale_or_conflicting_identity/s);

const verify = await sql("select (select count(*) from public.source_sync_runs), (select count(*) from scoring_private.requests), (select count(*) from scoring_private.row_history), (select count(*) from scoring_private.requests where request_id='synthetic-loser'), (select observed_category from public.scoring_source_rows where subscription_number='synthetic-race');");
assert.equal(verify.code, 0, verify.stderr);
assert.equal(verify.stdout.trim(), '2|2|2|0|APROBADO');
const direct = await sql("set role service_role; update public.scoring_source_rows set observed_category='RECHAZADO';");
assert.notEqual(direct.code, 0);
assert.match(direct.stderr, /42501/);
process.stdout.write('race: one winner, stale competitor rejected, no partial run; legacy direct write denied\n');
