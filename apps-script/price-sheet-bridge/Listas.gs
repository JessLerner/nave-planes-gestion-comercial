
function actualizarListas_(jobId) {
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
      const utf8 = value => Utilities.newBlob(value,'application/json; charset=UTF-8').getBytes();
      const bytes = utf8(body);
      const signature = Utilities.base64EncodeWebSafe(
        Utilities.computeHmacSha256Signature(utf8(stamp + '\n').concat(bytes),utf8(key)),
      ).replace(/=+$/,'');
      const response = UrlFetchApp.fetch(url,{
        method:'post',contentType:'application/json; charset=UTF-8',payload:bytes,
        headers:{'X-Listas-Time':stamp,'X-Listas-Signature':signature},
        muteHttpExceptions:true,followRedirects:false,
      });
      if (response.getResponseCode() !== 200) {
        const failure = new Error('El receptor no aceptó el pedido de Listas.');
        failure.status = response.getResponseCode();
        throw failure;
      }
      return JSON.parse(response.getContentText());
    };
    const { job,mode } = send({ action:'claim',jobId });
    if (mode !== 'draft-only') throw new Error('El receptor de Listas no confirmó el modo borrador.');
    if (!job) return;
    let outcome;
    try {
      outcome = leerPestanasListas_(sourceId);
    } catch (_) {
      outcome = { error:true };
    }
    const completion = { action:'complete',jobId:job.id,...outcome };
    try {
      send(completion);
    } catch (first) {
      try {
        send(completion);
      } catch (second) {
        if (first.status !== 401 || second.status !== 401) throw second;
        send({action:'complete',jobId:job.id,error:true,deliveryRejected:true});
        return;
      }
    }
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
  const metadata = read('?fields=properties(title),sheets(properties(sheetId,title,hidden))');
  const identities = JSON.parse(PropertiesService.getScriptProperties().getProperty('LISTAS_TAB_BRANDS_JSON') || '{}');
  const tabs = metadata.sheets
    .map(sheet => sheet.properties)
    .map(tab => ({ ...tab, brandKey: identities[String(tab.sheetId)] || tab.title }))
    .filter(tab => commercial.includes(tab.brandKey))
    .map(tab => {
      if (tab.hidden) return {title:tab.title,brandKey:tab.brandKey,hidden:true};
      try {
        const range = encodeURIComponent("'"+tab.title+"'!A1:O250");
        return {title:tab.title,brandKey:tab.brandKey,values:read('/values/'+range+'?valueRenderOption=UNFORMATTED_VALUE').values || []};
      } catch (_) { return {title:tab.title,brandKey:tab.brandKey}; }
    });
  return {sheetTitle:metadata.properties.title,tabs};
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

function doPost(event) {
  const reply = value => ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
  try {
    const {nonce,request,sign} = verificarSobreFirmadoListas_(event,'reader','LISTAS_READER_HMAC',1024);
    if (typeof request.jobId !== 'string' || !/^[a-f0-9-]{36}$/i.test(request.jobId)) return reply({ok:false});
    let result;
    if (request.action === 'verify_listas_read') {
      const sourceId = PropertiesService.getScriptProperties().getProperty('LISTAS_SHEET_ID');
      if (!sourceId) return reply({ok:false});
      result = {jobId:request.jobId,...leerPestanasListas_(sourceId)};
    } else if (request.action === 'run_listas_draft') {
      actualizarListas_(request.jobId);
      result = {jobId:request.jobId};
    } else return reply({ok:false});
    const payload = JSON.stringify(result);
    return reply({nonce,payload,signature:sign(['listas-reader-response',nonce,payload].join('\n'))});
  } catch (_) { return reply({ok:false}); }
}
function verificarSobreFirmadoListas_(event, purpose, property, maxLength) {
  const raw = event && event.postData && event.postData.contents;
  if (typeof raw !== 'string' || raw.length > maxLength) throw new Error('Solicitud inválida.');
  const {stamp,nonce,payload,signature} = JSON.parse(raw);
  const props = PropertiesService.getScriptProperties();
  const key = props.getProperty(property);
  if (!key || key.length < 32 || typeof stamp !== 'string' || !/^\d{13}$/.test(stamp) ||
      Math.abs(Date.now()-Number(stamp)) > 60000 ||
      typeof nonce !== 'string' || !/^[a-f0-9-]{36}$/i.test(nonce) || typeof payload !== 'string' ||
      typeof signature !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(signature)) throw new Error('Solicitud inválida.');
  const sign = value => Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(value,key)).replace(/=+$/,'');
  const expected = sign(['listas-'+purpose+'-request',stamp,nonce,payload].join('\n'));
  let difference = 0;
  for (let i=0;i<expected.length;i++) difference |= expected.charCodeAt(i)^signature.charCodeAt(i);
  if (difference) throw new Error('Solicitud inválida.');
  const prefix = 'LISTAS_NONCE_'+purpose+'_';
  const lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    if (props.getProperty(prefix+nonce)) throw new Error('Solicitud repetida.');
    const now = Date.now();
    if (Math.abs(now-Number(stamp))>60000) throw new Error('Solicitud vencida.');
    const existing = props.getProperties();
    Object.keys(existing).filter(name => name.startsWith(prefix) && Number(existing[name]) < now)
      .forEach(name => props.deleteProperty(name));
    props.setProperty(prefix+nonce,String(Number(stamp)+60000));
  } finally { lock.releaseLock(); }
  return {nonce, request:JSON.parse(payload), sign};
}
