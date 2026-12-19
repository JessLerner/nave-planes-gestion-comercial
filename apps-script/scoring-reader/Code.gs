const SCORING_BRANDS = ['fiat', 'jeep', 'leapmotor', 'renault', 'peugeot', 'citroën'];

function scoringIdentity_(settings) {
  const email = Session.getEffectiveUser().getEmail().toLowerCase();
  if (!email || email !== (settings.SCORING_READER_EMAIL || '').toLowerCase()) {
    throw new Error('Identidad lectora de Scoring no autorizada');
  }
}

function scoringGoogle_(url, token, brand) {
  const result = UrlFetchApp.fetch(url, {
    headers: { Authorization: 'Bearer ' + token },
    followRedirects: false, muteHttpExceptions: true,
  });
  if (result.getResponseCode() !== 200) {
    let reason = 'UNCLASSIFIED';
    try {
      const error = JSON.parse(result.getContentText()).error;
      const code = error?.details?.find(detail => detail.reason)?.reason || error?.errors?.[0]?.reason || error?.status;
      const known = ['SERVICE_DISABLED', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'PERMISSION_DENIED', 'IAM_PERMISSION_DENIED', 'accessNotConfigured', 'insufficientPermissions', 'forbidden', 'rateLimitExceeded'];
      if (known.includes(code)) reason = code;
    } catch (_) {}
    throw new Error(brand + ': Sheets HTTP ' + result.getResponseCode() + ' (' + reason + ')');
  }
  return JSON.parse(result.getContentText());
}

function scoringSources_(settings, includeRows) {
  scoringIdentity_(settings);
  const config = JSON.parse(settings.SCORING_TABS || '{}');
  const books = SCORING_BRANDS.map(brand => config[brand]?.id);
  if (books.some(id => typeof id !== 'string' || !/^[\w-]+$/.test(id)) || new Set(books).size !== SCORING_BRANDS.length) {
    throw new Error('Configuración de libros Scoring inválida');
  }
  const token = ScriptApp.getOAuthToken();
  const rows = [];
  const summary = {};
  for (const brand of SCORING_BRANDS) {
    const { id: book, tabs } = config[brand];
    if (!Array.isArray(tabs) || !tabs.length || new Set(tabs.map(tab => tab.sheetId)).size !== tabs.length) {
      throw new Error(brand + ': selector de pestañas inválido');
    }
    const base = 'https://sheets.googleapis.com/v4/spreadsheets/' + book;
    const read = path => scoringGoogle_(base + path, token, brand);
    const metadata = read('?fields=sheets(properties(sheetId,title,hidden))');
    for (const tab of tabs) {
      if (!Number.isSafeInteger(tab.sheetId) || tab.sheetId < 0 || !/^\d{4}-(0[1-9]|1[0-2])$/.test(tab.period)) {
        throw new Error(brand + ': período o pestaña inválidos');
      }
      const sheet = metadata.sheets.find(entry => entry.properties.sheetId === tab.sheetId)?.properties;
      if (!sheet || sheet.hidden) throw new Error(brand + ': pestaña no disponible');
      const title = "'" + sheet.title.replace(/'/g, "''") + "'!";
      const values = range => read('/values/' + encodeURIComponent(title + range)).values || [];
      const data = values(includeRows ? 'A1:U' : '1:1');
      const headers = (data[0] || []).map(value => String(value).trim().toUpperCase().replace(/\s+/g, ' '));
      const approved = ['FECHA', 'Nº', 'FCA', 'STELLANTIS', 'RASA', 'CISA', 'DOC', 'DOCU', 'SX',
        'DÉBITO', 'DEBITO', 'PAGO', 'DEBE', 'MODELO', 'CLIENTE', 'VENDEDOR', 'SUPERVISOR', 'ADM',
        'VIDEOLLAMADA', 'SELFIE DNI', 'MOTIVO RECHAZO 1', 'MOTIVO RECHAZO 2', 'MOTIVO APROBADO',
        'MOTIVO ANULADO', 'ESTADO', 'COMENTARIOS', 'COMENTARIO', 'SCORING OK'];
      const selected = headers.filter(name => approved.includes(name));
      if (!selected.includes('SX') || !selected.includes('ESTADO') || new Set(selected).size !== selected.length) {
        throw new Error(brand + ': encabezados inválidos');
      }
      if (!includeRows) continue;
      const sx = headers.indexOf('SX');
      const state = headers.indexOf('ESTADO');
      data.slice(1).forEach((entry, index) => {
        const subscription = String(entry[sx] ?? '').trim();
        if (!subscription) return;
        const details = {};
        headers.forEach((name, column) => {
          if (!approved.includes(name) || name === 'SX' || name === 'ESTADO') return;
          let value = String(entry[column] ?? '').replace(/https?:\/\/\S+/gi, '[enlace privado]');
          if (['DOC', 'DOCU', 'SELFIE DNI'].includes(name) && /\d{6,}/.test(value)) value = '[documento privado]';
          details[name] = value;
        });
        rows.push({
          id: [brand, tab.sheetId, index + 2].join(':'), brand, period: tab.period,
          subscription_number: subscription, observed_category: String(entry[state] ?? ''), details,
        });
      });
    }
    summary[brand] = { pestañas: tabs.length, encabezados: 'SX y ESTADO verificados' };
  }
  return { summary, rows };
}

function verificarMetadatosScoring() {
  const result = scoringSources_(PropertiesService.getScriptProperties().getProperties(), false);
  console.log(JSON.stringify(result.summary));
}

function scoringRejections_(settings) {
  const book = settings.SCORING_REJECTIONS_BOOK_ID;
  if (!book) return undefined;
  try {
    if (!/^[\w-]+$/.test(book)) throw new Error();
    const base = 'https://sheets.googleapis.com/v4/spreadsheets/' + book;
    const token = ScriptApp.getOAuthToken();
    const read = path => scoringGoogle_(base + path, token, 'Rechazos');
    const sheet = read('?fields=sheets(properties(sheetId,title,hidden))').sheets
      .find(entry => entry.properties.sheetId === 1433584886)?.properties;
    if (!sheet || sheet.hidden) throw new Error();
    const range = "'" + sheet.title.replace(/'/g, "''") + "'!B3:E";
    const values = read('/values/' + encodeURIComponent(range)).values;
    if (!values?.length || JSON.stringify(values).length > 100000) throw new Error();
    return values;
  } catch (_) {
    console.warn('Catálogo de rechazos no disponible. Se conservan los motivos originales.');
    return undefined;
  }
}

function refrescarScoring() {
  const settings = PropertiesService.getScriptProperties().getProperties();
  if (settings.SCORING_ENABLED !== 'true') return;
  const endpoint = settings.SCORING_RECEIVER_URL || '';
  const secret = settings.SCORING_SNAPSHOT_SECRET || '';
  if (endpoint !== 'https://gestioncomercial.naveplan.workers.dev/api/internal/scoring-snapshot' || secret.length < 32) {
    throw new Error('Destino o credencial de Scoring inválidos');
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const result = scoringSources_(settings, true);
    const response = UrlFetchApp.fetch(endpoint, {
      method: 'post', contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + secret },
      payload: JSON.stringify({
        refreshed_at: new Date().toISOString(), sources: Object.keys(result.summary), rows: result.rows,
        rejectionCatalog: scoringRejections_(settings),
      }),
      followRedirects: false, muteHttpExceptions: true,
    });
    if (response.getResponseCode() !== 204) throw new Error('Recepción Scoring HTTP ' + response.getResponseCode());
  } finally {
    lock.releaseLock();
  }
}

function instalarTriggerScoring() {
  const settings = PropertiesService.getScriptProperties().getProperties();
  scoringIdentity_(settings);
  if (settings.SCORING_ENABLED === 'true') throw new Error('Deshabilitá Scoring antes de instalar el trigger');
  const triggers = ScriptApp.getProjectTriggers().filter(trigger => trigger.getHandlerFunction() === 'refrescarScoring');
  if (triggers.length > 1) throw new Error('Hay más de un trigger de Scoring');
  if (!triggers.length) ScriptApp.newTrigger('refrescarScoring').timeBased().everyMinutes(5).create();
}

function prepararReceptorScoring() {
  const props = PropertiesService.getScriptProperties();
  const settings = props.getProperties();
  scoringIdentity_(settings);
  if (settings.SCORING_ENABLED !== 'false') throw new Error('Primero deshabilitá el envío');
  const endpoint = 'https://gestioncomercial.naveplan.workers.dev/api/internal/scoring-snapshot';
  const secret = settings.SCORING_SNAPSHOT_SECRET || Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid();
  props.setProperties({ SCORING_RECEIVER_URL: endpoint, SCORING_SNAPSHOT_SECRET: secret }, false);
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, secret, Utilities.Charset.UTF_8);
  console.log('Verificador SHA256 ' + digest.map(b => (b & 255).toString(16).padStart(2, '0')).join(''));
}

function activarScoring() {
  const props = PropertiesService.getScriptProperties();
  const settings = props.getProperties();
  scoringIdentity_(settings);
  if (settings.SCORING_ENABLED !== 'false') throw new Error('Revisá el estado de Scoring');
  instalarTriggerScoring();
  props.setProperty('SCORING_ENABLED', 'true');
  try {
    refrescarScoring();
  } catch (error) {
    props.setProperty('SCORING_ENABLED', 'false');
    throw error;
  }
}

function pausarScoring() {
  const props = PropertiesService.getScriptProperties();
  scoringIdentity_(props.getProperties());
  props.setProperty('SCORING_ENABLED', 'false');
}
