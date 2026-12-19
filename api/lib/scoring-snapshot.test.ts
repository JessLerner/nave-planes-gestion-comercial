import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { acceptScoringSnapshot, readScoringSnapshot } from './scoring-snapshot';

test('Apps Script entrega las fichas de seis libros y omite datos privados y columnas desconocidas', async () => {
  const brands = ['fiat', 'jeep', 'leapmotor', 'renault', 'peugeot', 'citroën'];
  const secret = 's'.repeat(40);
  const endpoint = 'https://gestioncomercial.naveplan.workers.dev/api/internal/scoring-snapshot';
  const settings = {
    SCORING_ENABLED: 'false', SCORING_READER_EMAIL: 'reader@example.com',
    SCORING_RECEIVER_URL: endpoint, SCORING_SNAPSHOT_SECRET: secret,
    SCORING_TABS: JSON.stringify(Object.fromEntries(brands.map(brand => [brand, { id: brand === 'citroën' ? 'citroen' : brand, tabs: [{ sheetId: 0, period: '2026-12' }] }]))),
  };
  const requests: Request[] = [];
  let dataReads = 0;
  const vm = {
    console: { log: (message: string) => assert.deepEqual(Object.keys(JSON.parse(message)), brands) },
    Session: { getEffectiveUser: () => ({ getEmail: () => settings.SCORING_READER_EMAIL }) },
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => settings }) },
    ScriptApp: { getOAuthToken: () => 'test-token' },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    UrlFetchApp: { fetch: (url: string, request: { method?: string; headers: Record<string, string>; payload?: string }) => {
      if (url === endpoint) {
        requests.push(new Request(url, { method: request.method, headers: { ...request.headers, 'Content-Type': 'application/json' }, body: request.payload }));
        return { getResponseCode: () => 204 };
      }
      assert.equal(request.method, undefined);
      const header = ['FECHA', 'SX', 'CLIENTE', 'ESTADO', 'MOTIVO  Aprobado', 'COMENTARIOS ', 'DOCU', 'EXTRA'];
      const metadata = url.includes('?fields=');
      const withRows = decodeURIComponent(url).endsWith('!A1:U');
      if (withRows) dataReads++;
      const values = [header];
      if (withRows) values.push(['5-dic', '001', 'Prueba', ' En revisión ', 'Control', 'https://example.invalid/document', '12345678', 'omitido']);
      const result = metadata ? { sheets: [{ properties: { sheetId: 0, title: 'Diciembre' } }] } : { values };
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify(result) };
    } },
  };
  const script = readFileSync(new URL('../../apps-script/scoring-reader/Code.gs', import.meta.url), 'utf8');
  runInNewContext(script + '\nverificarMetadatosScoring(); refrescarScoring();', vm);
  assert.equal(dataReads, 0);
  assert.equal(requests.length, 0);
  settings.SCORING_ENABLED = 'true';
  runInNewContext('refrescarScoring();', vm);
  assert.equal(dataReads, 6);
  const [sent] = requests;
  assert.ok(sent);
  let snapshot: string | null = null;
  const store = { get: async () => snapshot, put: async (_: string, value: string) => { snapshot = value; } };
  const verifier = createHash('sha256').update(secret).digest('hex');
  const replayVerifier = sent.clone();
  replayVerifier.headers.set('authorization', 'Bearer ' + verifier);
  assert.equal((await acceptScoringSnapshot(replayVerifier, store, verifier)).status, 401);
  assert.equal((await acceptScoringSnapshot(sent.clone(), store, '0'.repeat(64))).status, 401);
  assert.equal((await acceptScoringSnapshot(sent.clone(), store, verifier)).status, 204);
  assert.equal((await acceptScoringSnapshot(sent, store, verifier)).status, 409);
  const read = await readScoringSnapshot(store);
  assert.equal(read.rows.length, 6);
  for (const row of read.rows) {
    assert.equal(row.subscription_number, '001');
    assert.equal(row.observed_category, ' En revisión ');
    assert.deepEqual(row.details, {
      FECHA: '5-dic', CLIENTE: 'Prueba', 'MOTIVO APROBADO': 'Control',
      COMENTARIOS: '[enlace privado]', DOCU: '[documento privado]',
    });
  }
});
