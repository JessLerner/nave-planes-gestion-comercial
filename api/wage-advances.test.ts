import assert from 'node:assert/strict';
import test from 'node:test';
import { Pool } from 'pg';

test('Adelantos valida la fecha argentina del período y la conserva en la solicitud', async context => {
  const env = { POSTGRES_URL: 'postgresql://fixture:fixture@127.0.0.1:54322/fixture',
    SUPABASE_URL: 'https://auth.fixture.invalid', SUPABASE_ANON_KEY: 'fixture' };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  context.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  context.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, 'https://auth.fixture.invalid/auth/v1/user');
    return Response.json({ id: 'supervisor' });
  });
  const handler = (await import('./wage-advances')).default;
  const steps: string[] = [];
  let recorded: unknown[] | undefined;
  let today: string | undefined = '2027-01-15';
  let sales = 1;
  const period = { id: 'january', min_sales_for_advance: 1, max_advance_amount: '500000.00',
    advance_deadline: '2027-01-15', start_date: '2027-01-01' };
  context.mock.method(Pool.prototype, 'connect', async () => ({
    async query(sql: string, values?: unknown[]) {
      if (sql.includes('from public.profiles')) return { rows: [{ role: 'supervisor', team_id: 'team' }] };
      if (sql.includes('from public.sellers')) return { rowCount: 1 };
      if (sql.includes('pg_advisory_xact_lock')) {
        assert.match(sql, /naveplan\.commercial\.calendar/);
        steps.push('lock');
        return { rows: [] };
      }
      if (sql.includes('from public.monthly_config')) {
        assert.match(sql, /statement_timestamp\(\) at time zone 'America\/Argentina\/Buenos_Aires'/);
        assert.match(sql, /commercial_closed_at is null/);
        steps.push('period');
        return { rows: today ? [{ ...period, today }] : [] };
      }
      if (sql.includes('from public.sales_operations')) {
        assert.deepEqual(values, ['seller', period.start_date, today]);
        steps.push('sales');
        return { rows: [{ total: sales }] };
      }
      if (sql.includes('insert into public.wage_advances')) {
        assert.match(sql, /requested_by,request_date/);
        steps.push('insert');
        recorded = values;
        return { rows: [{ id: 'advance', request_date: today }] };
      }
      steps.push(sql);
      return { rows: [] };
    },
    release() { steps.push('release'); },
  }));

  async function request(amount = 250000) {
    steps.length = 0;
    recorded = undefined;
    let status = 200;
    let body: unknown;
    await handler({
      method: 'POST', headers: { authorization: 'Bearer fixture' },
      body: { action: 'request', seller_id: 'seller', amount },
    }, {
      status(code) { status = code; return this; },
      json(payload) { body = payload; return this; },
    });
    return { status, body };
  }

  assert.deepEqual(await request(), { status: 201, body: {
    success: true, advance: { id: 'advance', request_date: '2027-01-15' }, minSalesRequired: 1,
  } });
  assert.deepEqual(recorded, ['seller', 'january', 250000, 1, null, 'supervisor', '2027-01-15']);
  assert.deepEqual(steps, ['begin', 'lock', 'period', 'sales', 'insert', 'commit', 'release']);
  assert.equal((await request(500000.01)).status, 400);
  assert.equal(recorded, undefined);
  sales = 0;
  assert.equal((await request()).status, 400);
  assert.equal(recorded, undefined);
  today = '2027-02-01';
  assert.equal((await request()).status, 400);
  assert.deepEqual(steps, ['begin', 'lock', 'period', 'rollback', 'release']);
  today = undefined;
  assert.equal((await request()).status, 409);
  assert.deepEqual(steps, ['begin', 'lock', 'period', 'rollback', 'release']);
});
