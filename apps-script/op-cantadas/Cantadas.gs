// Add this file to the bound PARTE DIARIO Apps Script project. See README.
const CANTADAS_COLUMNS = {
  subscription: 'N° Suscripción', date: 'Fecha', client: 'Cliente', brand: 'Marca', model: 'Modelo',
  plan: 'Tipo de Plan', modality: 'Normal/Ultra', origin: 'Origen del Dato', seller: 'Vendedor',
  team: 'Equipo de Venta', quota: 'Valor Cuota #1', collected: 'Monto Cobrado',
  remaining: 'Monto Restante seña', condition: 'Seña o Completa', approvedBy: 'Autorizó Descuento',
  debit: 'Débito Automático',
};

function cantadasRevision(values, formulas, displayed) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify([values, formulas, displayed]),
    Utilities.Charset.UTF_8).map(byte => ('0' + ((byte + 256) % 256).toString(16)).slice(-2)).join('');
}

function cantadasRange(ss) {
  const sheet = ss.getSheetByName(SHEETS.DESTINO);
  if (!sheet) throw Error('cantadas_source_missing');
  const width = sheet.getLastColumn();
  const height = sheet.getLastRow();
  if (!height || !width) throw Error('cantadas_headers_missing');
  const headers = sheet.getRange(1, 1, 1, width).getValues()[0];
  const index = names => headerIndex(headers, names);
  const idColumn = index(['ID Venta']);
  if (idColumn < 0) throw Error('cantadas_id_missing');
  return { sheet, width, height, index, idColumn };
}

function cantadasSheetExport(ss) {
  // Reuse the v20 typed export for canonical ingestion. The separate display projection
  // supplies exact formatted cell values, including zeros and calculated balances.
  const result = exportIdVentas(ss);
  const source = cantadasRange(ss);
  const range = source.sheet.getRange(1, 1, source.height, source.width);
  const raw = range.getValues();
  const displayed = range.getDisplayValues();
  const formulas = range.getFormulas();
  const columns = Object.entries(CANTADAS_COLUMNS).map(([name, header]) => [name, source.index([header])]);
  const dni = source.index(['DNI', 'DNI Cliente', 'Documento Cliente']);
  let cursor = 0;
  for (let i = 1; i < raw.length; i++) {
    if (!raw[i].some(value => value !== '')) continue;
    const row = result.idVentas[cursor++];
    if (!row || key(row['ID Venta']) !== key(raw[i][source.idColumn])) throw Error('cantadas_source_changed');
    row['Fila de origen'] = i + 1;
    row['OP Cantadas'] = {
      revision: cantadasRevision(raw[i], formulas[i], displayed[i]),
      fields: Object.fromEntries(columns.map(([name, col]) => [name, col < 0 || displayed[i][col] === '' ? null : displayed[i][col]])),
      rawFields: Object.fromEntries(columns.map(([name, col]) => {
        const value = col < 0 ? null : raw[i][col];
        return [name, value === '' ? null : value instanceof Date ? dateValue(value) : value];
      })),
      dni: dni < 0 || displayed[i][dni] === '' ? null : displayed[i][dni],
    };
  }
  if (cursor !== result.idVentas.length) throw Error('cantadas_source_changed');
  return { ...result, version: 1 };
}

function cantadasApplyEdit(ss, body) {
  const source = cantadasRange(ss);
  if (source.height <= 1 || !/^[0-9a-f-]{36}$/.test(String(body.idVenta)) ||
      !/^[0-9a-f]{64}$/.test(String(body.revision)) || !body.fields ||
      typeof body.fields !== 'object' || Array.isArray(body.fields)) throw Error('cantadas_invalid_edit');
  const ids = source.sheet.getRange(2, source.idColumn + 1, source.height - 1).getValues();
  const matches = ids.flatMap(([value], i) => key(value) === key(body.idVenta) ? [i + 2] : []);
  if (matches.length !== 1) throw Error('cantadas_ambiguous_identity');
  const range = source.sheet.getRange(matches[0], 1, 1, source.width);
  const current = range.getValues()[0];
  const formulas = range.getFormulas()[0];
  const changes = [];
  for (const [field, value] of Object.entries(body.fields)) {
    if (!Object.prototype.hasOwnProperty.call(CANTADAS_COLUMNS, field) || ['date', 'seller', 'team', 'remaining'].includes(field)) {
      throw Error('cantadas_protected_field');
    }
    const col = source.index([CANTADAS_COLUMNS[field]]);
    const valid = typeof value === 'number' ? Number.isFinite(value) && value >= 0
      : typeof value === 'string' && value.length <= 240 && !/^[=+@-]/.test(value.trim());
    if (col < 0 || formulas[col] || !valid) throw Error('cantadas_invalid_field');
    if (current[col] !== value) changes.push([col, value]);
  }
  if (!changes.length) return { idVenta: body.idVenta };
  if (cantadasRevision(current, formulas, range.getDisplayValues()[0]) !== body.revision) throw Error('cantadas_stale_revision');
  const proposed = current.slice();
  changes.forEach(([col, value]) => { proposed[col] = value; });
  const sub = source.index(['N° Suscripción']);
  const client = source.index(['Cliente']);
  if (!customerKey(proposed[client])) throw Error('cantadas_client_required');
  if (proposed[sub] && source.height > 2) {
    const values = source.sheet.getRange(2, 1, source.height - 1, source.width).getValues();
    values.splice(matches[0] - 2, 1);
    if (conflictsWithSubscription(values, sub, client, proposed[sub], proposed[client])) throw Error('cantadas_duplicate');
  }
  // One range write. Preserve every unrelated cell and existing formula.
  range.setValues([proposed.map((value, col) => formulas[col] || (typeof value === 'string' && value.startsWith('=') ? "'" + value : value))]);
  SpreadsheetApp.flush();
  return { idVenta: body.idVenta };
}

function cantadasProducerAction(ss, body) {
  const write = body.action === 'editCantada';
  const keyName = write ? 'NAVE_CANTADAS_WRITE_TOKEN' : 'NAVE_VENTAS_EXPORT_TOKEN';
  const secret = PropertiesService.getScriptProperties().getProperty(keyName);
  if (!secret || secret !== body.token) throw Error('Acceso denegado.');
  return write ? cantadasApplyEdit(ss, body) : cantadasSheetExport(ss);
}
