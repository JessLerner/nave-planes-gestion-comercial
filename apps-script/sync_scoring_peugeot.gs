/**
 * Nave Planes — sincronizador de Scoring Peugeot.
 *
 * Instalar este archivo en un proyecto Apps Script independiente o en el
 * proyecto de integración. No escribe en ninguna hoja ni modifica Parte
 * Diario: sólo lee la planilla compartida y hace POST hacia Supabase.
 *
 * Configuración única (desde Apps Script > Project Settings > Script
 * properties):
 *   NAVE_SCORING_INGEST_SECRET = valor de INGEST_SHARED_SECRET en Supabase
 *   NAVE_SCORING_START_DATE = primera fecha permitida, formato YYYY-MM-DD
 *                             (por ejemplo: 2026-10-01)
 */

const NAVE_SCORING_CONFIG = Object.freeze({
  spreadsheetId: '1NT-zw6FoiBzEevgCVHasC3EgBZiahGv7E4mPGm2d-Ko',
  sourceUrl: 'https://docs.google.com/spreadsheets/d/1NT-zw6FoiBzEevgCVHasC3EgBZiahGv7E4mPGm2d-Ko/edit',
  endpoint: 'https://vguoyqfdmwktrsclkqjd.supabase.co/functions/v1/ingest-scoring-sheet',
  brand: 'Peugeot',
  batchSize: 400,
  secretProperty: 'NAVE_SCORING_INGEST_SECRET',
  startDateProperty: 'NAVE_SCORING_START_DATE',
  sheetsProperty: 'NAVE_SCORING_SHEETS',
  brandProperty: 'NAVE_SCORING_BRAND',
  spreadsheetProperty: 'NAVE_SCORING_SPREADSHEET_ID',
});

function naveScoringNormalizeHeader_(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function naveScoringRows_(sheet) {
  return naveScoringIndexedRows_(sheet).map((entry) => entry.row)
    .filter((row) => Object.keys(row).some((key) => naveScoringNormalizeHeader_(key) === 'sx' && String(row[key] || '').trim()));
}

function naveScoringIndexedRows_(sheet) {
  const values = sheet.getDataRange().getDisplayValues();
  if (values.length < 2) return [];

  const headers = values[0].map(String);
  const sxIndex = headers.findIndex((header) => naveScoringNormalizeHeader_(header) === 'sx');
  if (sxIndex < 0) throw new Error(`La pestaña "${sheet.getName()}" no tiene la columna SX.`);

  return values.slice(1)
    .map((row, rowIndex) => ({ rowNumber: rowIndex + 2, row: headers.reduce((record, header, index) => {
      record[header] = row[index] || '';
      return record;
    }, {}) }));
}

function naveScoringDate_(value) {
  const source = String(value || '').trim();
  const iso = source.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const match = source.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (iso) return naveScoringDate_(`${iso[3]}/${iso[2]}/${iso[1]}`);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[3]), Number(match[2]) - 1, Number(match[1])));
  if (date.getUTCFullYear() !== Number(match[3]) || date.getUTCMonth() !== Number(match[2]) - 1 || date.getUTCDate() !== Number(match[1])) return null;
  return date;
}

// Validate the entire selection before any batch is sent; never choose a winner.
function naveScoringPrepare_(sheets, startDate) {
  const seen = new Map();
  const prepared = [];
  let invalidDates = 0;
  let duplicates = 0;
  let missingSubscriptions = 0;
  const review = [];
  sheets.forEach((sheet) => {
    const rows = naveScoringIndexedRows_(sheet);
    const eligible = [];
    rows.forEach(({ row, rowNumber }) => {
      const sxKey = Object.keys(row).find((key) => naveScoringNormalizeHeader_(key) === 'sx');
      const dateKey = Object.keys(row).find((key) => naveScoringNormalizeHeader_(key) === 'fecha');
      const sx = String(row[sxKey] || '').trim();
      const stateKey = Object.keys(row).find((key) => naveScoringNormalizeHeader_(key) === 'estado');
      if (!sx && !String(dateKey ? row[dateKey] : '').trim() && !String(stateKey ? row[stateKey] : '').trim()) return;
      const date = naveScoringDate_(dateKey ? row[dateKey] : '');
      const location = `${sheet.getName()}!${rowNumber}`;
      if (!sx) {
        missingSubscriptions += 1;
        if (review.length < 20) review.push(`Sin SX: ${location}`);
        return;
      }
      if (seen.has(sx)) {
        duplicates += 1;
        if (review.length < 20) review.push(`SX repetida: ${seen.get(sx)} / ${location}`);
      } else seen.set(sx, location);
      if (!date) {
        invalidDates += 1;
        if (review.length < 20) review.push(`Fecha: ${location}`);
      }
      else if (date.getTime() >= startDate.getTime()) eligible.push(row);
    });
    prepared.push({ sheetName: sheet.getName(), rows: eligible });
  });
  if (invalidDates || duplicates || missingSubscriptions) {
    throw new Error(`Scoring requiere revisión: ${invalidDates} fecha(s) inválida(s) o ambigua(s), ${duplicates} SX duplicada(s), ${missingSubscriptions} fila(s) sin SX. Ubicaciones (máximo 20): ${review.join('; ')}. No se enviaron filas.`);
  }
  return prepared;
}

function naveScoringSelectedSheets_(spreadsheet, rawNames) {
  let names;
  try { names = JSON.parse(rawNames || ''); } catch (_) { throw new Error('NAVE_SCORING_SHEETS debe ser una lista JSON de pestañas visibles.'); }
  if (!Array.isArray(names) || names.length === 0 || names.some((name) => typeof name !== 'string' || !name.trim()) || new Set(names).size !== names.length) {
    throw new Error('NAVE_SCORING_SHEETS debe contener nombres únicos de pestañas visibles.');
  }
  return names.map((name) => {
    const sheet = spreadsheet.getSheetByName(name);
    if (!sheet || sheet.isSheetHidden()) throw new Error('Una pestaña seleccionada no existe o está oculta.');
    return sheet;
  });
}

/** Builds, but does not send, one atomic request for all selected sheets.
 * Version entries must come from an authenticated authoritative reader:
 * { subscription: string, version: string | null }. Null means confirmed absent.
 */
function naveScoringPrepareAtomicRequest_(brand, prepared, versionEntries) {
  const normalizedBrand = String(brand || '').trim().toLowerCase();
  if (!normalizedBrand || !Array.isArray(prepared) || !Array.isArray(versionEntries)) throw new Error('Datos de preparación atómica inválidos.');
  const versions = new Map();
  versionEntries.forEach((entry) => {
    if (!entry || typeof entry.subscription !== 'string' || !entry.subscription.trim() || entry.subscription !== entry.subscription.trim()
      || (entry.version !== null && (typeof entry.version !== 'string' || !entry.version || entry.version !== entry.version.trim()))
      || versions.has(entry.subscription)) throw new Error('Versiones de Scoring inválidas o duplicadas.');
    versions.set(entry.subscription, entry.version);
  });
  const seen = new Set();
  let count = 0;
  const sheets = prepared.map((sheet) => {
    if (!sheet || typeof sheet.sheetName !== 'string' || !sheet.sheetName.trim() || !Array.isArray(sheet.rows)) throw new Error('Pestañas de Scoring inválidas.');
    const rows = sheet.rows.map((source) => {
      if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('Fila de Scoring inválida.');
      const key = Object.keys(source).find((header) => naveScoringNormalizeHeader_(header) === 'sx');
      const subscription = String(key ? source[key] : '').trim();
      if (!subscription || seen.has(subscription) || !versions.has(subscription)) throw new Error('SX duplicada o sin versión acreditada.');
      seen.add(subscription);
      count += 1;
      if (count > 5000) throw new Error('La selección supera el máximo del contrato atómico.');
      return { source, expectedVersion: versions.get(subscription) };
    });
    return { name: sheet.sheetName, rows };
  });
  if (!count || versions.size !== count) throw new Error('Las versiones no coinciden con la selección.');

  // Persist only a digest and opaque request ID. Never persist source rows or SX.
  const content = JSON.stringify({ brand: normalizedBrand, sheets });
  const digest = Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, content, Utilities.Charset.UTF_8));
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const properties = PropertiesService.getScriptProperties();
    const pending = properties.getProperty('NAVE_SCORING_ATOMIC_PENDING');
    let reservation;
    if (pending) {
      try { reservation = JSON.parse(pending); } catch (_) { throw new Error('Solicitud pendiente inválida; requiere revisión.'); }
      if (!reservation || typeof reservation.requestId !== 'string' || !reservation.requestId || reservation.digest !== digest) {
        throw new Error('Existe una solicitud pendiente distinta; requiere revisión antes de continuar.');
      }
    } else {
      reservation = { requestId: Utilities.getUuid(), digest };
      properties.setProperty('NAVE_SCORING_ATOMIC_PENDING', JSON.stringify(reservation));
    }
    return { mode: 'atomic', requestId: reservation.requestId, brand: normalizedBrand, sheets };
  } finally {
    lock.releaseLock();
  }
}

function naveScoringStartDate_() {
  const value = PropertiesService.getScriptProperties()
    .getProperty(NAVE_SCORING_CONFIG.startDateProperty);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) {
    throw new Error(`Falta o es inválida la Script Property ${NAVE_SCORING_CONFIG.startDateProperty}. Usa YYYY-MM-DD.`);
  }
  const start = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || start.toISOString().slice(0, 10) !== value) {
    throw new Error(`La Script Property ${NAVE_SCORING_CONFIG.startDateProperty} no representa una fecha válida.`);
  }
  return start;
}

function naveScoringRowsFromDate_(sheet, startDate) {
  const rows = naveScoringRows_(sheet);
  return rows.filter((row) => {
    const date = naveScoringDate_(row.FECHA);
    return date !== null && date.getTime() >= startDate.getTime();
  });
}

function naveScoringPost_(sheetName, rows, secret, brand, spreadsheetId) {
  const payload = {
    brand,
    sourceUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
    sheetName,
    rows,
  };
  const response = UrlFetchApp.fetch(NAVE_SCORING_CONFIG.endpoint, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-ingest-secret': secret },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
  const status = response.getResponseCode();
  if (status < 200 || status >= 300) {
    throw new Error(`Supabase respondió HTTP ${status} al sincronizar "${sheetName}".`);
  }
  const result = JSON.parse(response.getContentText());
  if (!result || result.success !== true || result.stored !== rows.length) {
    throw new Error(`Respuesta inesperada de Supabase al sincronizar "${sheetName}".`);
  }
  return result.stored;
}

/**
 * Sincroniza las pestañas Peugeot que estén visibles para la cuenta dueña del
 * script. Puede ejecutarse manualmente o con un disparador horario.
 */
function naveSyncPeugeotScoring_(maximumRows) {
  const secret = PropertiesService.getScriptProperties()
    .getProperty(NAVE_SCORING_CONFIG.secretProperty);
  if (!secret) {
    throw new Error(`Falta la Script Property ${NAVE_SCORING_CONFIG.secretProperty}.`);
  }
  const startDate = naveScoringStartDate_();

  const properties = PropertiesService.getScriptProperties();
  const configuredId = properties.getProperty(NAVE_SCORING_CONFIG.spreadsheetProperty);
  const configuredBrand = properties.getProperty(NAVE_SCORING_CONFIG.brandProperty);
  if (Boolean(configuredId) !== Boolean(configuredBrand)) throw new Error('Configurar marca y libro conjuntamente.');
  const spreadsheetId = configuredId || NAVE_SCORING_CONFIG.spreadsheetId;
  const brand = configuredBrand || NAVE_SCORING_CONFIG.brand;
  const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  const sheets = naveScoringSelectedSheets_(spreadsheet, properties.getProperty(NAVE_SCORING_CONFIG.sheetsProperty));
  const prepared = naveScoringPrepare_(sheets, startDate);

  let sent = 0;
  let batches = 0;
  let remaining = maximumRows;
  prepared.forEach((sheet) => {
    if (remaining !== null && remaining <= 0) return;
    const rows = sheet.rows;
    const rowsToSync = remaining === null ? rows : rows.slice(0, remaining);
    for (let index = 0; index < rowsToSync.length; index += NAVE_SCORING_CONFIG.batchSize) {
      const batch = rowsToSync.slice(index, index + NAVE_SCORING_CONFIG.batchSize);
      sent += naveScoringPost_(sheet.sheetName, batch, secret, brand, spreadsheetId);
      batches += 1;
      if (remaining !== null) remaining -= batch.length;
    }
  });

  // No registra filas ni credenciales en el log: sólo un resumen operativo.
  console.log(`Scoring Peugeot sincronizado desde ${startDate.toISOString().slice(0, 10)}: ${sent} filas en ${batches} lote(s).`);
  return { sheets: sheets.length, rows: sent, batches };
}

/** Prueba segura: sincroniza sólo las primeras cinco filas con SX. */
function syncPeugeotScoringPilot() {
  return naveSyncPeugeotScoring_(5);
}

/** Sincronización completa de todas las pestañas Peugeot detectadas. */
function syncPeugeotScoringToNavePlanes() {
  return naveSyncPeugeotScoring_(null);
}

/** Crea un único disparador cada seis horas; no duplica el existente. */
function installPeugeotScoringSixHourlyTrigger() {
  ScriptApp.getProjectTriggers()
    .filter((trigger) => trigger.getHandlerFunction() === 'syncPeugeotScoringToNavePlanes')
    .forEach((trigger) => ScriptApp.deleteTrigger(trigger));

  ScriptApp.newTrigger('syncPeugeotScoringToNavePlanes')
    .timeBased()
    .everyHours(6)
    .create();
}
