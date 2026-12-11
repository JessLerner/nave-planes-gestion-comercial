import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { prepareAtomicScoringBatch } from '../supabase/functions/ingest-scoring-sheet/atomic-batch.ts';

const context = vm.createContext({});
vm.runInContext(readFileSync(new URL('./sync_scoring_peugeot.gs', import.meta.url), 'utf8'), context);
const makeSheet = (name, rows, hidden = false) => ({
  getName: () => name,
  isSheetHidden: () => hidden,
  getDataRange: () => ({ getDisplayValues: () => [['FECHA', 'SX', 'ESTADO'], ...rows] }),
});
const start = new Date('2026-11-01T00:00:00Z');

test('selects only explicitly named visible tabs', () => {
  const sheets = [makeSheet('NOVIEMBRE 2026', []), makeSheet('ANTERIOR', [], true)];
  const book = { getSheetByName: (name) => sheets.find((sheet) => sheet.getName() === name) };
  assert.equal(context.naveScoringSelectedSheets_(book, '["NOVIEMBRE 2026"]').length, 1);
  assert.throws(() => context.naveScoringSelectedSheets_(book, '["ANTERIOR"]'));
  assert.throws(() => context.naveScoringSelectedSheets_(book, '["NO EXISTE"]'));
  assert.throws(() => context.naveScoringSelectedSheets_(book, '["NOVIEMBRE 2026","NOVIEMBRE 2026"]'));
});

test('accepts explicit dates and retains the source state', () => {
  const rows = context.naveScoringPrepare_([makeSheet('A', [['1/11/2026', 'sx-a', 'FALTA DOC'], ['2026-12-01', 'sx-b', 'VENCIDA']])], start);
  assert.equal(rows[0].rows.length, 2);
  assert.equal(rows[0].rows[0].ESTADO, 'FALTA DOC');
});

test('rejects ambiguous dates and duplicate SX across sheets before sending', () => {
  assert.throws(() => context.naveScoringPrepare_([makeSheet('A', [['1-dic', 'sx-a', 'PENDIENTE']])], start), /Fecha: A!2/);
  assert.throws(() => context.naveScoringPrepare_([makeSheet('A', [['01/11/2026', 'sx-a', 'APROBADO']]), makeSheet('B', [['01/12/2026', 'sx-a', 'RECHAZADO']])], start), /SX repetida: A!2 \/ B!2/);
});

test('checks duplicates before batching even beyond 400 rows', () => {
  const rows = Array.from({ length: 401 }, (_, index) => ['01/11/2026', `sx-${index}`, 'APROBADO']);
  rows.push(['02/11/2026', 'sx-0', 'RECHAZADO']);
  assert.throws(() => context.naveScoringPrepare_([makeSheet('A', rows)], start), /1 SX duplicada/);
});

test('invalid source stops the full sync before HTTP', () => {
  const props = { NAVE_SCORING_INGEST_SECRET: 'synthetic', NAVE_SCORING_START_DATE: '2026-11-01', NAVE_SCORING_SHEETS: '["A"]' };
  let posts = 0;
  context.PropertiesService = { getScriptProperties: () => ({ getProperty: (key) => props[key] }) };
  context.SpreadsheetApp = { openById: () => ({ getSheetByName: () => makeSheet('A', [['1-dic', 'sx-a', 'PENDIENTE']]) }) };
  context.UrlFetchApp = { fetch: () => { posts += 1; } };
  assert.throws(() => context.naveSyncPeugeotScoring_(null), /Fecha: A!2/);
  assert.equal(posts, 0);
});

test('records a row with date or state and no SX for review, ignoring empty rows', () => {
  const valid = makeSheet('A', [['', '', ''], ['01/11/2026', 'sx-a', 'APROBADO']]);
  assert.equal(context.naveScoringPrepare_([valid], start)[0].rows.length, 1);
  assert.throws(() => context.naveScoringPrepare_([makeSheet('A', [['01/11/2026', '', 'PENDIENTE']])], start), /Sin SX: A!2/);
});

test('six configured brands use only selected visible sheets and preserve literal state', () => {
  for (const brand of ['Fiat', 'Jeep', 'Leapmotor', 'Renault', 'Peugeot', 'Citroën']) {
    const props = {
      NAVE_SCORING_INGEST_SECRET: 'synthetic', NAVE_SCORING_START_DATE: '2026-11-01',
      NAVE_SCORING_SHEETS: '["NOVIEMBRE","DICIEMBRE"]',
      NAVE_SCORING_BRAND: brand, NAVE_SCORING_SPREADSHEET_ID: `fixture-${brand}`,
    };
    const sheets = [makeSheet('NOVIEMBRE', [['01/11/2026', 'synthetic-1', 'VENCIDA']]), makeSheet('DICIEMBRE', [['01/12/2026', 'synthetic-2', 'FALTA DOC']])];
    const sent = [];
    context.PropertiesService = { getScriptProperties: () => ({ getProperty: (key) => props[key] }) };
    context.SpreadsheetApp = { openById: (id) => {
      assert.equal(id, `fixture-${brand}`);
      return { getSheetByName: (name) => sheets.find((sheet) => sheet.getName() === name) };
    } };
    context.UrlFetchApp = { fetch: (_url, options) => {
      const payload = JSON.parse(options.payload);
      sent.push(payload);
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ success: true, stored: payload.rows.length }) };
    } };
    context.console = { log: () => {} };
    const result = context.naveSyncPeugeotScoring_(null);
    assert.equal(result.rows, 2);
    assert.equal(sent.length, 2);
    assert.deepEqual(sent.map((batch) => batch.brand), [brand, brand]);
    assert.deepEqual(sent.map((batch) => batch.rows[0].ESTADO), ['VENCIDA', 'FALTA DOC']);
  }
});

test('duplicate SX in a later sheet prevents all simulated HTTP batches', () => {
  const props = { NAVE_SCORING_INGEST_SECRET: 'synthetic', NAVE_SCORING_START_DATE: '2026-11-01', NAVE_SCORING_SHEETS: '["A","B"]' };
  const sheets = [makeSheet('A', [['01/11/2026', 'same-sx', 'APROBADO']]), makeSheet('B', [['01/12/2026', 'same-sx', 'RECHAZADO']])];
  let posts = 0;
  context.PropertiesService = { getScriptProperties: () => ({ getProperty: (key) => props[key] }) };
  context.SpreadsheetApp = { openById: () => ({ getSheetByName: (name) => sheets.find((sheet) => sheet.getName() === name) }) };
  context.UrlFetchApp = { fetch: () => { posts += 1; } };
  assert.throws(() => context.naveSyncPeugeotScoring_(null), /SX repetida/);
  assert.equal(posts, 0);
});

test('atomic producer retains request ID on retry and persists only digest metadata', () => {
  const props = new Map();
  let sequence = 0;
  context.PropertiesService = { getScriptProperties: () => ({ getProperty: (key) => props.get(key), setProperty: (key, value) => props.set(key, value) }) };
  context.LockService = { getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) };
  context.Utilities = {
    DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
    computeDigest: (_algorithm, value) => createHash('sha256').update(value).digest(),
    base64EncodeWebSafe: (bytes) => bytes.toString('base64url'), getUuid: () => `synthetic-${++sequence}`,
  };
  const prepared = [{ sheetName: 'NOVIEMBRE', rows: [{ SX: 'sx-synthetic', FECHA: '01/11/2026', ESTADO: 'VENCIDA' }] }];
  const versions = [{ subscription: 'sx-synthetic', version: null }];
  const first = context.naveScoringPrepareAtomicRequest_('Fiat', prepared, versions);
  const retry = context.naveScoringPrepareAtomicRequest_('Fiat', prepared, versions);
  assert.equal(first.requestId, retry.requestId);
  assert.equal(first.sheets[0].rows[0].expectedVersion, null);
  assert.equal(prepareAtomicScoringBatch(JSON.parse(JSON.stringify(first))).ok, true);
  assert.equal([...props.values()][0].includes('sx-synthetic'), false);
  assert.equal([...props.values()][0].includes('VENCIDA'), false);
  assert.throws(() => context.naveScoringPrepareAtomicRequest_('Fiat', [{ sheetName: 'NOVIEMBRE', rows: [{ SX: 'sx-synthetic', FECHA: '02/11/2026' }] }], versions), /pendiente distinta/);
});

test('atomic producer rejects absent, conflicting and extra authoritative versions', () => {
  const prepared = [{ sheetName: 'A', rows: [{ SX: 'sx-synthetic', FECHA: '01/11/2026' }] }];
  assert.throws(() => context.naveScoringPrepareAtomicRequest_('Fiat', prepared, []), /sin versión/);
  assert.throws(() => context.naveScoringPrepareAtomicRequest_('Fiat', prepared, [{ subscription: 'sx-synthetic' }]), /Versiones/);
  assert.throws(() => context.naveScoringPrepareAtomicRequest_('Fiat', prepared, [{ subscription: 'sx-synthetic', version: null }, { subscription: 'sx-synthetic', version: 'v1' }]), /Versiones/);
  assert.throws(() => context.naveScoringPrepareAtomicRequest_('Fiat', prepared, [{ subscription: 'sx-synthetic', version: null }, { subscription: 'extra', version: null }]), /no coinciden/);
});
