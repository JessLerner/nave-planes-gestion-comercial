import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Client, Pool } from 'pg';

const url = process.env.NAVE_TEST_DATABASE_URL;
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
