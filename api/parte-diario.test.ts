import assert from 'node:assert/strict';
import test from 'node:test';
import { reserveNativeSale } from './parte-diario';

const sale = {
  idVenta: '10000000-0000-4000-8000-000000000001',
  fecha: '2027-01-04',
  cliente: 'Cliente sintético',
} as Parameters<typeof reserveNativeSale>[2];
const actorId = '10000000-0000-4000-8000-000000000002';
const option = {
  seller_id: '10000000-0000-4000-8000-000000000003',
  staff_id: '10000000-0000-4000-8000-000000000004',
  team_id: '10000000-0000-4000-8000-000000000005',
  supervisor_id: '10000000-0000-4000-8000-000000000006',
  branch: null,
  seller: 'Vendedor sintético',
  supervisor: 'Supervisión sintética',
};
const periodId = '10000000-0000-4000-8000-000000000007';

function fixture(period: string | null, reserved = false) {
  const steps: string[] = [];
  const inserts: unknown[][] = [];
  const database = {
    connect: async () => ({
      query: async (sql: string, params?: unknown[]) => {
        if (sql.startsWith('select pg_advisory_xact_lock')) {
          assert.match(sql, /naveplan\.commercial\.calendar/);
          steps.push('calendar lock');
        } else if (sql.startsWith('select exists')) {
          assert.match(sql, /commercial_closed_at is null/);
          assert.match(sql, /count\(\*\)=1/);
          assert.deepEqual(params, [sale.idVenta, sale.fecha]);
          steps.push('admission check');
        } else if (sql.startsWith('insert')) {
          assert.match(sql, /commercial_period_id/);
          steps.push('insert');
          inserts.push(params ?? []);
        } else {
          steps.push(sql);
        }
        return { rows: [{ reserved, period_id: period }] };
      },
      release: () => { steps.push('release'); },
    }),
  } as unknown as Parameters<typeof reserveNativeSale>[0];
  return { database, steps, inserts };
}

test('admite una venta nueva con el período y la atribución de Legajos bajo el bloqueo del calendario', async () => {
  const { database, steps, inserts } = fixture(periodId);
  await reserveNativeSale(database, actorId, sale, option);
  assert.deepEqual(steps, ['begin', 'calendar lock', 'admission check', 'insert', 'commit', 'release']);
  assert.deepEqual(inserts, [[
    sale.idVenta, actorId, option.seller_id, option.staff_id, option.team_id, option.supervisor_id,
    option.branch, JSON.stringify(sale), option.supervisor, option.seller, periodId,
  ]]);
});

test('un período sin vigencia inequívoca bloquea una identidad nueva antes de escribir', async () => {
  const { database, steps, inserts } = fixture(null);
  await assert.rejects(() => reserveNativeSale(database, actorId, sale, option),
    { status: 409, message: 'No hay un período comercial vigente para registrar esta venta.' });
  assert.deepEqual(steps, ['begin', 'calendar lock', 'admission check', 'rollback', 'release']);
  assert.deepEqual(inserts, []);
});

test('el intento ya admitido antes del cierre no se inserta de nuevo', async () => {
  const { database, steps, inserts } = fixture(null, true);
  await reserveNativeSale(database, actorId, sale, option);
  assert.deepEqual(steps, ['begin', 'calendar lock', 'admission check', 'commit', 'release']);
  assert.deepEqual(inserts, []);
});

test('una identidad ya escrita en la fuente sólo puede continuar si tiene un intento registrado', async () => {
  const unowned = fixture(periodId);
  await assert.rejects(() => reserveNativeSale(unowned.database, actorId, sale, option, true),
    { status: 409, message: 'La identidad ya existe en ID Ventas. Conservá el formulario y solicitá conciliación.' });
  assert.deepEqual(unowned.inserts, []);

  const admitted = fixture(null, true);
  await reserveNativeSale(admitted.database, actorId, sale, option, true);
  assert.deepEqual(admitted.steps, ['begin', 'calendar lock', 'admission check', 'commit', 'release']);
  assert.deepEqual(admitted.inserts, []);
});
