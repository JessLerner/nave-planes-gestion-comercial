// Creates and removes its own schema-only database; never copies application data.
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { Client } from 'pg';

const source = new URL(process.env.NAVE_TEST_DATABASE_URL || '');
if (!['127.0.0.1', 'localhost'].includes(source.hostname) || source.port !== '54322' || source.pathname !== '/postgres') throw new Error('Se requiere PostgreSQL local en 127.0.0.1:54322/postgres.');
const name = `nave_fox_test_${randomBytes(6).toString('hex')}`;
const control = new Client({ connectionString: source.toString(), ssl: false });
await control.connect();
let created = false;
try {
  if ((await control.query('select 1 from pg_database where datname=$1', [name])).rowCount) throw new Error('La base temporal ya existe.');
  await control.query(`create database "${name}" template template0`);
  created = true;
  const target = new URL(source); target.pathname = `/${name}`;
  const temporary = new Client({ connectionString: target.toString(), ssl: false });
  await temporary.connect();
  try { await temporary.query('drop schema public'); } finally { await temporary.end(); }
  const command = `pg_dump -U postgres --schema-only --no-owner --no-privileges -n public -n auth postgres | psql -X -q -v ON_ERROR_STOP=1 -U postgres -d ${name}`;
  await new Promise((resolve, reject) => {
    const child = spawn('docker', ['exec', 'supabase_db_naveplan_local_bootstrap', 'sh', '-c', command], { stdio: ['ignore', 'ignore', 'pipe'] });
    let error = ''; child.stderr.on('data', chunk => { error += chunk; });
    child.on('error', reject); child.on('close', code => code === 0 ? resolve() : reject(new Error(`No se pudo preparar el esquema aislado: ${error.slice(0, 1500)}`)));
  });
  const env = { ...process.env, NAVE_TEST_DATABASE_URL: target.toString(), DATABASE_URL: target.toString(), SUPABASE_URL:'http://127.0.0.1:54321', SUPABASE_ANON_KEY:'synthetic', NAVE_FOX_PERSISTENT_TEST:'1' };
  const args = process.env.NAVE_FOX_WORKER_TEST === '1'
    ? ['src/test-support/runFoxWorkerIsolated.mjs']
    : ['--import','tsx','--test','--test-name-pattern=importaciones concurrentes confirman','src/test-support/foxImport.integration.test.ts'];
  const code = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env, stdio:'inherit' });
    child.on('error', reject); child.on('close', resolve);
  });
  if (code !== 0) throw new Error('La prueba aislada no pasó.');
} finally {
  if (created) await control.query(`drop database "${name}"`);
  await control.end();
}
