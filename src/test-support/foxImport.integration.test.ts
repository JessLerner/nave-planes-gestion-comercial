import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Client, Pool, type PoolClient } from 'pg';

const url = process.env.NAVE_TEST_DATABASE_URL;
test('Fox: importaciones concurrentes confirman ambos cortes en base aislada', { skip: !url || process.env.NAVE_FOX_PERSISTENT_TEST !== '1' }, async context => {
  const target = new URL(url!);
  assert.ok(['127.0.0.1', 'localhost'].includes(target.hostname) && target.port === '54322');
  assert.match(target.pathname, /^\/nave_fox_test_[a-f0-9]{12}$/);
  const admin = randomUUID();
  const control = new Client({ connectionString: url, ssl: false });
  await control.connect();
  await control.query('insert into auth.users(id) values($1)', [admin]);
  await control.query("insert into public.profiles(id,full_name,role) values($1,'Synthetic admin','admin')", [admin]);
  context.mock.method(globalThis, 'fetch', async () => Response.json({ id: admin }));
  const originalConnect = Pool.prototype.connect;
  let acquired!: () => void, resume!: () => void;
  const locked = new Promise<void>(resolve => { acquired = resolve; });
  const gate = new Promise<void>(resolve => { resume = resolve; });
  let sequence = 0;
  context.mock.method(Pool.prototype, 'connect', async function (this: Pool) {
    const client = await (originalConnect as unknown as (this: Pool) => Promise<PoolClient>).call(this);
    const index = sequence++;
    const query = client.query.bind(client);
    return { query: async (sql: string, values?: unknown[]) => {
      const result = await query(sql, values);
      if (index === 0 && sql.includes('pg_advisory_xact_lock')) { acquired(); await gate; }
      return result;
    }, release: client.release.bind(client) } as never;
  } as never);
  try {
    const { default: handler } = await import('../../api/fox-leads-import');
    const call = async (leadId: string, extractedAt: string, hash: string) => {
      let code = 0; let payload: any;
      const res = { status(n: number) { code = n; return res; }, json(v: unknown) { payload = v; return res; } };
      await handler({ method:'POST', headers:{ authorization:'Bearer synthetic' }, body:{ snapshotDate:'2026-11-28', periodStart:'2026-11-01', periodEnd:'2026-11-28', extractedAt, fileName:'synthetic.xls', fileHash:hash.repeat(64), leads:[{ leadId, status:'Sin gestión' }] } }, res);
      return { code, payload };
    };
    const first = call('FIRST', '2026-11-28T10:00:00Z', 'a');
    await locked;
    let finished = false;
    const second = call('SECOND', '2026-11-28T11:00:00Z', 'b').then(value => { finished = true; return value; });
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(finished, false);
    resume();
    const one = await first, two = await second;
    assert.equal(one.code, 200); assert.equal(two.code, 200);
    assert.notEqual(one.payload.runId, two.payload.runId);
    assert.equal((await control.query("select count(*)::int n from public.fox_import_runs where status='completed' and summary->>'via'='full_report'")).rows[0].n, 2);
    const rows = await control.query('select fox_lead_id, import_run_id from public.fox_lead_daily_snapshots');
    assert.equal(rows.rowCount, 1);
    assert.equal(rows.rows[0].fox_lead_id, 'SECOND');
    assert.equal(rows.rows[0].import_run_id, two.payload.runId);
  } finally { resume(); await control.end(); }
});
test('Fox métricas: excluyen filas ajenas al último corte completo de la misma fecha', { skip: !url || process.env.NAVE_TEST_DATABASE_ACKNOWLEDGE_ISOLATED !== '1' }, async context => {
  const target = new URL(url!);
  assert.ok(['127.0.0.1', 'localhost'].includes(target.hostname) && target.port === '54322');
  const db = new Client({ connectionString: url, ssl: false });
  await db.connect(); await db.query('begin');
  context.mock.method(Pool.prototype, 'query', ((sql: string, values?: unknown[]) => db.query(sql, values)) as never);
  const admin = randomUUID();
  context.mock.method(globalThis, 'fetch', async () => Response.json({ id: admin }));
  try {
    assert.equal((await db.query('select count(*)::int as n from public.fox_import_runs')).rows[0].n, 0);
    await db.query('insert into auth.users(id) values ($1)', [admin]);
    await db.query("insert into public.profiles(id,full_name,role) values ($1,'Synthetic admin','admin')", [admin]);
    const run = (await db.query("insert into public.fox_import_runs(snapshot_date,period_start,period_end,source_file_name,source_file_sha256,received_rows,stored_rows,summary) values('2026-11-28','2026-11-01','2026-11-28','synthetic',repeat('a',64),1,1,'{\"via\":\"full_report\"}') returning id")).rows[0].id;
    const other = (await db.query("insert into public.fox_import_runs(snapshot_date,period_start,period_end,source_file_name,source_file_sha256,received_rows,stored_rows,status,summary) values('2026-11-28','2026-11-01','2026-11-28','synthetic',repeat('b',64),1,1,'failed','{}') returning id")).rows[0].id;
    await db.query("insert into public.fox_lead_daily_snapshots(snapshot_date,fox_lead_id,lead_status,import_run_id) values('2026-11-28','VALID','Sin gestión',$1),('2026-11-28','EXTRANEO','Cerrado',$2)", [run, other]);
    const { default: handler } = await import('../../api/fox-leads-metrics');
    let code = 0; let payload: any;
    const res = { status(n: number) { code = n; return res; }, json(value: unknown) { payload = value; return res; } };
    await handler({ method: 'GET', headers: { authorization: 'Bearer synthetic' }, query: {} }, res);
    assert.equal(code, 200);
    assert.equal(payload.summary.total_leads, 1);
    assert.equal(payload.summary.sin_gestion, 1);
    assert.equal(payload.summary.cerrados, 0);
  } finally { await db.query('rollback'); await db.end(); }
});
test('Fox handler: importación completa, reintentos, fallo y permisos con rollback', { skip: !url || process.env.NAVE_TEST_DATABASE_ACKNOWLEDGE_ISOLATED !== '1' }, async context => {
  const target = new URL(url!);
  assert.ok(['127.0.0.1', 'localhost'].includes(target.hostname) && target.port === '54322');
  const db = new Client({ connectionString: url, ssl: false });
  await db.connect();
  await db.query('begin');
  let failInsert = false;
  const query = async (sql: string, values?: unknown[]) => {
    if (failInsert && sql.includes('insert into public.fox_lead_daily_snapshots')) { failInsert = false; throw new Error('synthetic failure'); }
    const commands: Record<string, string> = { begin: 'savepoint fox_handler', commit: 'release savepoint fox_handler', rollback: 'rollback to savepoint fox_handler' };
    return db.query(commands[sql] ?? sql, values);
  };
  context.mock.method(Pool.prototype, 'connect', async () => ({ query, release() {} }) as never);
  context.mock.method(Pool.prototype, 'query', query as never);
  const adminId = randomUUID(), supervisorId = randomUUID();
  context.mock.method(globalThis, 'fetch', async (_input: string | URL | Request, init?: RequestInit) => {
    const token = new Headers(init?.headers).get('authorization');
    return token === 'Bearer admin' ? Response.json({ id: adminId }) : token === 'Bearer supervisor' ? Response.json({ id: supervisorId }) : new Response('', { status: 401 });
  });
  try {
    const existing = await db.query('select (select count(*) from public.fox_import_runs)::int as runs, (select count(*) from public.fox_lead_daily_snapshots)::int as rows');
    assert.deepEqual(existing.rows[0], { runs: 0, rows: 0 }, 'La prueba sólo acepta tablas Fox locales vacías.');
    await db.query('insert into auth.users(id) values ($1),($2)', [adminId, supervisorId]);
    await db.query("insert into public.profiles(id,full_name,role) values ($1,'Test admin','admin'),($2,'Test supervisor','supervisor')", [adminId, supervisorId]);
    const { default: handler } = await import('../../api/fox-leads-import');
    const { default: metrics } = await import('../../api/fox-leads-metrics');
    const invoke = async (fn: typeof handler, method: string, token: string, body?: unknown) => {
      let code = 0; let payload: any;
      const res = { status(n: number) { code = n; return res; }, json(v: unknown) { payload = v; return res; } };
      await fn({ method, headers: { authorization: `Bearer ${token}` }, body, query: {} }, res);
      return { code, payload };
    };
    const report = (extractedAt: string, leads: object[], hash: string) => ({ snapshotDate: '2026-11-28', periodStart: '2026-11-01', periodEnd: '2026-11-28', fileName: 'synthetic.xls', fileHash: hash.repeat(64), extractedAt, leads });
    const first = report('2026-11-27T12:00:00Z', [{ leadId: 'A', status: 'Cerrado', sold: true }, { leadId: 'B', status: 'Sin gestión' }], 'a');
    assert.equal((await invoke(handler, 'POST', 'supervisor', first)).code, 403);
    assert.equal((await invoke(handler, 'POST', 'admin', first)).code, 200);
    assert.equal((await invoke(handler, 'POST', 'admin', first)).payload.repeated, true);
    const second = report('2026-11-27T12:01:00Z', [{ leadId: 'B', status: 'Sin gestión' }], 'b');
    assert.equal((await invoke(handler, 'POST', 'admin', second)).code, 200);
    const shown = await invoke(metrics as typeof handler, 'GET', 'admin');
    assert.equal(shown.code, 200); assert.equal(shown.payload.summary.total_leads, 1); assert.equal(shown.payload.summary.sin_gestion, 1);
    assert.equal((await invoke(handler, 'POST', 'admin', first)).code, 409);
    failInsert = true;
    assert.equal((await invoke(handler, 'POST', 'admin', report('2026-11-27T12:02:00Z', [{ leadId: 'C' }], 'c'))).code, 500);
    assert.equal((await invoke(metrics as typeof handler, 'GET', 'admin')).payload.summary.total_leads, 1);
    assert.equal((await db.query("select count(*)::int as n from public.fox_import_runs where status='failed'")).rows[0].n, 1);
    if (process.env.FOX_TEST_REPORT_PATH) {
      const { readFile } = await import('node:fs/promises');
      const { parseFoxLeadReport } = await import('../services/fox/parseFoxLeadReport');
      const bytes = await readFile(process.env.FOX_TEST_REPORT_PATH);
      const preview = await parseFoxLeadReport(new File([bytes], 'report.xls'));
      assert.equal(preview.invalidRows, 0);
      const result = await invoke(handler, 'POST', 'admin', report('2026-11-27T12:03:00Z', preview.rows, 'd'));
      assert.equal(result.code, 200);
      const actual = await invoke(metrics as typeof handler, 'GET', 'admin');
      const status = (value: string | null) => (value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
      assert.equal(actual.payload.summary.total_leads, preview.rows.length);
      assert.equal(actual.payload.summary.sin_gestion, preview.rows.filter(row => status(row.status) === 'sin gestion').length);
      assert.equal(actual.payload.summary.cerrados, preview.rows.filter(row => status(row.status) === 'cerrado').length);
      assert.equal(actual.payload.summary.vendidos, preview.rows.filter(row => row.sold === true).length);
    }
  } finally {
    await db.query('rollback');
    await db.end();
  }
});

test('Fox: el bloqueo transaccional excluye una segunda conexión y se libera al revertir', { skip: !url || process.env.NAVE_TEST_DATABASE_ACKNOWLEDGE_ISOLATED !== '1' }, async () => {
  const target = new URL(url!);
  assert.ok(['127.0.0.1', 'localhost'].includes(target.hostname) && target.port === '54322');
  const first = new Client({ connectionString: url, ssl: false });
  const second = new Client({ connectionString: url, ssl: false });
  await first.connect(); await second.connect();
  try {
    await first.query('begin'); await second.query('begin');
    await first.query("select pg_advisory_xact_lock(hashtext('nave:fox:full-report'))");
    assert.equal((await second.query("select pg_try_advisory_xact_lock(hashtext('nave:fox:full-report')) as acquired")).rows[0].acquired, false);
    await first.query('rollback');
    assert.equal((await second.query("select pg_try_advisory_xact_lock(hashtext('nave:fox:full-report')) as acquired")).rows[0].acquired, true);
  } finally {
    await first.query('rollback').catch(() => undefined); await second.query('rollback').catch(() => undefined);
    await first.end(); await second.end();
  }
});

test('Fox métricas: Administración, Gerencia y Supervisión respetan su alcance', { skip: !url || process.env.NAVE_TEST_DATABASE_ACKNOWLEDGE_ISOLATED !== '1' }, async context => {
  const target = new URL(url!);
  assert.ok(['127.0.0.1', 'localhost'].includes(target.hostname) && target.port === '54322');
  const db = new Client({ connectionString: url, ssl: false });
  await db.connect(); await db.query('begin');
  const query = (sql: string, values?: unknown[]) => db.query(sql, values);
  context.mock.method(Pool.prototype, 'query', query as never);
  const ids = { admin: randomUUID(), manager: randomUUID(), supervisor: randomUUID(), managerStaff: randomUUID(), otherManager: randomUUID(), team: randomUUID(), otherTeam: randomUUID() };
  context.mock.method(globalThis, 'fetch', async (_input: string | URL | Request, init?: RequestInit) => {
    const role = new Headers(init?.headers).get('authorization')?.replace('Bearer ', '') as keyof typeof ids;
    return ids[role] ? Response.json({ id: ids[role] }) : new Response('', { status: 401 });
  });
  try {
    const existing = await db.query('select count(*)::int as n from public.fox_import_runs');
    assert.equal(existing.rows[0].n, 0, 'La prueba sólo acepta tablas Fox locales vacías.');
    await db.query("insert into public.staff_members(id,full_name) values($1,'Manager test'),($2,'Other manager test')", [ids.managerStaff, ids.otherManager]);
    await db.query("insert into public.teams(id,name,manager_staff_id) values($1,'Team test',$2),($3,'Other team test',$4)", [ids.team, ids.managerStaff, ids.otherTeam, ids.otherManager]);
    await db.query('insert into auth.users(id) values ($1),($2),($3)', [ids.admin, ids.manager, ids.supervisor]);
    await db.query("insert into public.profiles(id,full_name,role,team_id,staff_member_id) values($1,'Admin test','admin',null,null),($2,'Manager test','gerente',null,$3),($4,'Supervisor test','supervisor',$5,null)", [ids.admin, ids.manager, ids.managerStaff, ids.supervisor, ids.team]);
    const run = (await db.query("insert into public.fox_import_runs(snapshot_date,period_start,period_end,source_file_name,source_file_sha256,received_rows,stored_rows,summary) values('2026-11-28','2026-11-01','2026-11-28','synthetic',repeat('a',64),2,2,'{\"via\":\"full_report\"}') returning id")).rows[0].id;
    await db.query("insert into public.fox_lead_daily_snapshots(snapshot_date,fox_lead_id,team_id,lead_status,import_run_id) values('2026-11-28','A',$1,'Sin gestión',$3),('2026-11-28','B',$2,'Cerrado',$3)", [ids.team, ids.otherTeam, run]);
    const { default: handler } = await import('../../api/fox-leads-metrics');
    const call = async (role: string, teamId?: string) => {
      let code = 0; let payload: any; const res = { status(n: number) { code=n; return res; }, json(v: unknown) { payload=v; return res; } };
      await handler({ method:'GET', headers:{ authorization:`Bearer ${role}` }, query: teamId ? { teamId } : {} }, res);
      return { code, payload };
    };
    assert.equal((await call('admin')).payload.summary.total_leads, 2);
    assert.equal((await call('manager')).payload.summary.total_leads, 1);
    assert.equal((await call('supervisor')).payload.summary.total_leads, 1);
    assert.equal((await call('supervisor', ids.otherTeam)).payload.summary.total_leads, 0);
    assert.equal((await call('invalid')).code, 401);
  } finally { await db.query('rollback'); await db.end(); }
});

test('Fox Worker: solicitud HTTP autenticada llega al importador y métricas', { skip: !url || process.env.NAVE_TEST_DATABASE_ACKNOWLEDGE_ISOLATED !== '1' }, async context => {
  const target = new URL(url!);
  assert.ok(['127.0.0.1', 'localhost'].includes(target.hostname) && target.port === '54322');
  const db = new Client({ connectionString: url, ssl: false });
  await db.connect(); await db.query('begin');
  const query = (sql: string, values?: unknown[]) => db.query(({ begin:'savepoint fox_worker', commit:'release savepoint fox_worker', rollback:'rollback to savepoint fox_worker' } as Record<string, string>)[sql] ?? sql, values);
  context.mock.method(Pool.prototype, 'connect', async () => ({ query, release() {} }) as never);
  context.mock.method(Pool.prototype, 'query', query as never);
  const admin = randomUUID();
  context.mock.method(globalThis, 'fetch', async (_input: string | URL | Request, init?: RequestInit) => new Headers(init?.headers).get('authorization') === 'Bearer synthetic' ? Response.json({ id: admin }) : new Response('', { status: 401 }));
  try {
    assert.equal((await db.query('select count(*)::int as n from public.fox_import_runs')).rows[0].n, 0);
    await db.query('insert into auth.users(id) values ($1)', [admin]);
    await db.query("insert into public.profiles(id,full_name,role) values ($1,'Admin test','admin')", [admin]);
    const worker = (await import('../../cloudflare/worker')).default;
    const env = { DATABASE_URL: url!, SUPABASE_URL: 'http://127.0.0.1:54321', SUPABASE_ANON_KEY: 'synthetic', ASSETS: { fetch: async () => new Response('', { status: 404 }) } };
    const payload = { snapshotDate:'2026-11-28', periodStart:'2026-11-01', periodEnd:'2026-11-28', extractedAt:'2026-11-28T12:00:00Z', fileName:'synthetic.xls', fileHash:'a'.repeat(64), leads:[{ leadId:'A', status:'Sin gestión' }] };
    const endpoint = 'https://example.invalid/api/fox-leads-import';
    const request = (authorization: string) => new Request(endpoint, { method:'POST', headers:{ authorization, 'content-type':'application/json' }, body:JSON.stringify(payload) });
    assert.equal((await worker.fetch(request(''), env)).status, 401);
    const imported = await worker.fetch(request('Bearer synthetic'), env);
    assert.equal(imported.status, 200); assert.equal((await imported.json() as { stored:number }).stored, 1);
    const response = await worker.fetch(new Request('https://example.invalid/api/fox-leads-metrics', { headers:{ authorization:'Bearer synthetic' } }), env);
    assert.equal(response.status, 200); assert.equal((await response.json() as { summary:{ total_leads:number } }).summary.total_leads, 1);
    const http = await import('node:http');
    const server = http.createServer(async (req, res) => {
      try {
        const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const request = new Request(`http://127.0.0.1${req.url}`, { method:req.method, headers: Object.fromEntries(Object.entries(req.headers).filter((entry): entry is [string, string] => typeof entry[1] === 'string')), ...(chunks.length ? { body:Buffer.concat(chunks) } : {}) });
        const result = await worker.fetch(request, env);
        res.writeHead(result.status, { 'content-type': 'application/json' }); res.end(await result.text());
      } catch { res.writeHead(500); res.end(); }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address(); assert.ok(address && typeof address !== 'string');
      const sent = await new Promise<number>((resolve, reject) => {
        const req = http.request({ hostname:'127.0.0.1', port:address.port, path:'/api/fox-leads-import', method:'POST', headers:{ authorization:'Bearer synthetic', 'content-type':'application/json' } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode || 0)); });
        req.on('error', reject); req.end(JSON.stringify({ ...payload, extractedAt:'2026-11-28T12:01:00Z' }));
      });
      assert.equal(sent, 200);
      const result = await new Promise<{ status:number; body:string }>((resolve, reject) => {
        const req = http.get({ hostname:'127.0.0.1', port:address.port, path:'/api/fox-leads-metrics', headers:{ authorization:'Bearer synthetic' } }, res => {
          let body=''; res.setEncoding('utf8'); res.on('data', chunk => { body += chunk; }); res.on('end', () => resolve({ status:res.statusCode || 0, body }));
        }); req.on('error', reject);
      });
      assert.equal(result.status, 200); assert.equal(JSON.parse(result.body).summary.total_leads, 1);
    } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  } finally { await db.query('rollback'); await db.end(); }
});

test('Fox: dos importaciones completas concurrentes usan el bloqueo del handler', { skip: !url || process.env.NAVE_TEST_DATABASE_ACKNOWLEDGE_ISOLATED !== '1' }, async context => {
  const target = new URL(url!);
  assert.ok(['127.0.0.1', 'localhost'].includes(target.hostname) && target.port === '54322');
  const clients = [new Client({ connectionString: url, ssl: false }), new Client({ connectionString: url, ssl: false })];
  await Promise.all(clients.map(client => client.connect()));
  await Promise.all(clients.map(client => client.query('begin')));
  const ids = [randomUUID(), randomUUID()];
  let acquired!: () => void, resume!: () => void;
  const acquiredPromise = new Promise<void>(resolve => { acquired = resolve; });
  const gate = new Promise<void>(resolve => { resume = resolve; });
  let next = 0;
  context.mock.method(Pool.prototype, 'connect', async () => {
    const index = next++;
    const db = clients[index];
    assert.ok(db);
    const query = async (sql: string, values?: unknown[]) => {
      const mapped = ({ begin:'savepoint fox_concurrent', commit:'release savepoint fox_concurrent', rollback:'rollback to savepoint fox_concurrent' } as Record<string, string>)[sql] ?? sql;
      const result = await db.query(mapped, values);
      if (index === 0 && sql.includes('pg_advisory_xact_lock')) { acquired(); await gate; }
      return result;
    };
    return { query, release() {} } as never;
  });
  context.mock.method(globalThis, 'fetch', async (_input: string | URL | Request, init?: RequestInit) => {
    const token = new Headers(init?.headers).get('authorization');
    return Response.json({ id: token === 'Bearer first' ? ids[0] : ids[1] });
  });
  try {
    for (let i=0; i<2; i++) {
      const count = await clients[i].query('select count(*)::int as n from public.fox_import_runs');
      assert.equal(count.rows[0].n, 0);
      await clients[i].query('insert into auth.users(id) values($1)', [ids[i]]);
      await clients[i].query("insert into public.profiles(id,full_name,role) values($1,'Concurrent test','admin')", [ids[i]]);
    }
    const { default: handler } = await import('../../api/fox-leads-import');
    const call = async (token: string, leadId: string) => {
      let code = 0; const res = { status(n: number) { code=n; return res; }, json(_v: unknown) { return res; } };
      await handler({ method:'POST', headers:{ authorization:`Bearer ${token}` }, body:{ snapshotDate:'2026-11-28', periodStart:'2026-11-01', periodEnd:'2026-11-28', extractedAt: token === 'first' ? '2026-11-28T10:00:00Z' : '2026-11-28T11:00:00Z', fileName:'synthetic.xls', fileHash:'a'.repeat(64), leads:[{ leadId }] } }, res);
      return code;
    };
    const first = call('first', 'A');
    await acquiredPromise;
    let secondFinished = false;
    const second = call('second', 'B').then(code => { secondFinished = true; return code; });
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(secondFinished, false, 'La segunda importación debe esperar el bloqueo.');
    resume();
    assert.equal(await first, 200);
    await clients[0].query('rollback'); // releases the first outer test transaction and its lock
    assert.equal(await second, 200);
  } finally {
    resume();
    for (const client of clients) { await client.query('rollback').catch(() => undefined); await client.end(); }
  }
});
