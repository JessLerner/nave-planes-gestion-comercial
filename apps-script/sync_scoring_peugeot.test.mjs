import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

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
