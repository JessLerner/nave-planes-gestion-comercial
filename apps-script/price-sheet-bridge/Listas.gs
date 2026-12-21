
function actualizarListas() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    const sourceId = props.getProperty('LISTAS_SHEET_ID');
    const url = props.getProperty('LISTAS_INGEST_URL');
    const key = props.getProperty('LISTAS_INGEST_SECRET');
    if (!sourceId || !/^https:\/\/[^?#]+$/.test(url || '') || !key || key.length < 32) {
      throw new Error('Configuración de Listas incompleta.');
    }
    const leaseId = Utilities.getUuid();
    const send = payload => {
      const body = JSON.stringify({ sourceId, leaseId, ...payload });
      const stamp = String(Date.now());
      const signature = Utilities.base64EncodeWebSafe(
        Utilities.computeHmacSha256Signature(stamp + '\n' + body,key),
      ).replace(/=+$/,'');
      const response = UrlFetchApp.fetch(url,{
        method:'post',contentType:'application/json',payload:body,
        headers:{'X-Listas-Time':stamp,'X-Listas-Signature':signature},
        muteHttpExceptions:true,followRedirects:false,
      });
      if (response.getResponseCode() !== 200) throw new Error('Receptor de Listas: HTTP '+response.getResponseCode());
      return JSON.parse(response.getContentText());
    };
    const { job } = send({ action:'claim' });
    if (!job) return;
    let outcome;
    try {
      outcome = { tabs: leerPestanasListas_(sourceId) };
    } catch (_) {
      outcome = { error:true };
    }
    const completion = { action:'complete',jobId:job.id,...outcome };
    try { send(completion); } catch (_) { send(completion); }
    console.log(JSON.stringify({ module:'listas',jobId:job.id,status:'entregado' }));
  } finally { lock.releaseLock(); }
}

function leerPestanasListas_(sourceId) {
  const base = 'https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(sourceId);
  const token = ScriptApp.getOAuthToken();
  const read = path => {
    const response = UrlFetchApp.fetch(base+path,{
      method:'get',headers:{Authorization:'Bearer '+token},
      muteHttpExceptions:true,followRedirects:false,
    });
    if (response.getResponseCode() !== 200) throw new Error('Lectura de Listas: HTTP '+response.getResponseCode());
    return JSON.parse(response.getContentText());
  };
  const commercial = ['RENAULT','JEEP','PEUGEOT','CITROEN','FIAT','LEAPMOTOR'];
  return read('?fields=sheets(properties(title,hidden))').sheets
    .map(sheet => sheet.properties)
    .filter(tab => commercial.includes(tab.title))
    .map(tab => {
      if (tab.hidden) return {title:tab.title,hidden:true};
      try {
        const range = encodeURIComponent("'"+tab.title+"'!A1:O250");
        return {title:tab.title,values:read('/values/'+range+'?valueRenderOption=UNFORMATTED_VALUE').values || []};
      } catch (_) { return {title:tab.title}; }
    });
}

// Run only with LISTAS_SHEET_ID set to the private synthetic spreadsheet.
function verificarTransporteListas() {
  const props = PropertiesService.getScriptProperties();
  const sourceId = props.getProperty('LISTAS_SHEET_ID');
  const url = props.getProperty('LISTAS_INGEST_URL');
  const key = props.getProperty('LISTAS_INGEST_SECRET');
  if (!sourceId || !/^https:\/\/[^?#]+$/.test(url || '') || !key || key.length < 32) {
    throw new Error('Configuración de Listas incompleta.');
  }
  const metadata = UrlFetchApp.fetch('https://sheets.googleapis.com/v4/spreadsheets/' +
    encodeURIComponent(sourceId) + '?fields=spreadsheetId', {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    followRedirects: false, muteHttpExceptions: true,
  });
  if (metadata.getResponseCode() !== 200 || JSON.parse(metadata.getContentText()).spreadsheetId !== sourceId) {
    throw new Error('Falló la lectura de metadatos de la hoja de prueba.');
  }
  const body = JSON.stringify({ action:'probe', sourceId, leaseId:Utilities.getUuid() });
  const stamp = String(Date.now());
  const signature = Utilities.base64EncodeWebSafe(
    Utilities.computeHmacSha256Signature(stamp + '\n' + body,key),
  ).replace(/=+$/,'');
  const response = UrlFetchApp.fetch(url,{
    method:'post',contentType:'application/json',payload:body,
    headers:{'X-Listas-Time':stamp,'X-Listas-Signature':signature},
    muteHttpExceptions:true,followRedirects:false,
  });
  if (response.getResponseCode() !== 200 || !JSON.parse(response.getContentText()).probe) {
    throw new Error('La comprobación HTTPS de Listas no fue aceptada.');
  }
  console.log('Listas: lectura de metadatos y HTTPS firmado aprobados.');
}
