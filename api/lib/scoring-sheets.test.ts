import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { readScoringSheets, scoringRows } from './scoring-sheets.ts';

test('preserves the visible SX and literal state without returning source data', () => {
  assert.deepEqual(scoringRows('fiat', '2026-12', 42, [
    ['ESTADO', 'CLIENTE', ' SX '], ['VENCIDA ', 'Dato sintético', ' 0012 '],
  ]), [{ id: 'fiat:42:2', brand: 'fiat', subscription_number: '0012', observed_category: 'VENCIDA ', period: '2026-12' }]);
});

test('rejects missing or ambiguous headings and does not invent an SX', () => {
  assert.throws(() => scoringRows('fiat', '2026-12', 42, [['SX', 'ESTADO', 'ESTADO']]));
  assert.throws(() => scoringRows('fiat', '2026-12', 42, [['SX', 'CATEGORIA']]));
  assert.deepEqual(scoringRows('fiat', '2026-12', 42, [['SX', 'ESTADO'], ['', 'PENDIENTE']]), []);
});

test('reads all six sources through one read-only grant and retains only a valid snapshot', async t => {
  const brands = ['fiat', 'jeep', 'leapmotor', 'renault', 'peugeot', 'citroën'];
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const config = {
    SCORING_GOOGLE_EMAIL: 'scoring@example.invalid',
    SCORING_GOOGLE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    SCORING_SHEETS_CONFIG: JSON.stringify(brands.map((brand, index) => ({
      brand, id: `fixture-${index}`, tabs: [{ sheetId: 42, period: '2026-12' }],
    }))),
  };
  for (const [name, value] of Object.entries(config)) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => { if (before === undefined) delete process.env[name]; else process.env[name] = before; });
  }
  let grants = 0;
  let failure = 0;
  const books = new Set();
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === 'oauth2.googleapis.com') {
      grants++;
      const assertion = (init?.body as URLSearchParams).get('assertion')!;
      const claims = JSON.parse(Buffer.from(assertion.split('.')[1], 'base64url').toString());
      assert.equal(claims.iss, config.SCORING_GOOGLE_EMAIL);
      assert.equal(claims.scope, 'https://www.googleapis.com/auth/spreadsheets.readonly');
      return Response.json({ access_token: 'synthetic' });
    }
    assert.equal(url.hostname, 'sheets.googleapis.com');
    assert.equal(init?.method, undefined);
    books.add(url.pathname.split('/')[3]);
    if (failure) return new Response(null, { status: failure });
    const range = decodeURIComponent(url.pathname.split('/values/')[1] ?? '');
    if (!range) return Response.json({ sheets: [{ properties: { sheetId: 42, title: 'Fixture' } }] });
    if (range.endsWith('!1:1')) return Response.json({ values: [['SX', 'CLIENTE', 'ESTADO']] });
    if (range.endsWith('!A2:A')) return Response.json({ values: [['0001']] });
    assert.ok(range.endsWith('!C2:C'));
    return Response.json({ values: [['VENCIDA ']] });
  });
  const [first, concurrent] = await Promise.all([readScoringSheets(), readScoringSheets()]);
  assert.deepEqual(first, concurrent);
  assert.equal(first.status, 'available');
  assert.equal(grants, 1);
  assert.equal(books.size, 6);
  assert.deepEqual(first.rows.map(row => row.brand), brands);
  assert.ok(first.rows.every(row => row.subscription_number === '0001' && row.observed_category === 'VENCIDA '));
  failure = 503;
  const fallback = await readScoringSheets();
  assert.equal(fallback.status, 'stale');
  assert.deepEqual(fallback.rows, first.rows);
  failure = 403;
  const denied = await readScoringSheets();
  assert.equal(denied.status, 'unavailable');
  assert.deepEqual(denied.rows, []);
});
