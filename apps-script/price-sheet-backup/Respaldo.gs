// Call only from the authenticated server entry point once approved.
function procesarRespaldoListas_(request) {
  if (!request || !['read','create'].includes(request.action) ||
      !/^\d{4}\/(0[1-9]|1[0-2])\/[a-f0-9-]{36}\.(?:json|xlsx)$/i.test(request.key)) {
    throw new Error('Solicitud de respaldo inválida.');
  }
  const isWorkbook = request.key.endsWith('.xlsx');
  const mimeType = isWorkbook
    ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    : 'application/json';
  if (isWorkbook && request.action === 'create') {
    const pattern = /^Listas - [\p{L}\p{N}-]{1,60} - (\d{4}-(?:0[1-9]|1[0-2])) - v[1-9]\d{0,15}\.xlsx$/u;
    const name = typeof request.displayName === 'string' && request.displayName.match(pattern);
    if (!name || name[1] !== request.key.slice(0,7).replace('/','-')) {
      throw new Error('Nombre comercial de respaldo inválido.');
    }
  }
  const folder = PropertiesService.getScriptProperties().getProperty('LISTAS_BACKUP_FOLDER_ID');
  if (!/^[\w-]+$/.test(folder || '')) throw new Error('Falta destino de respaldo.');
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const api = 'https://www.googleapis.com/drive/v3/';
    const info = llamarDriveListas_(api + 'files/' + folder +
      '?fields=mimeType,ownedByMe,capabilities(canAddChildren)').body;
    if (info.mimeType !== 'application/vnd.google-apps.folder' ||
        !info.ownedByMe || !info.capabilities.canAddChildren) throw new Error('Destino no disponible para el escritor.');
    comprobarPrivacidadListas_(api,folder);

    const [year,month,filename] = request.key.split('/');
    const legacy = buscarCopiaListas_(api,folder,request.key);
    let monthFolder = null;
    let current = null;
    if (!legacy) {
      const create = request.action === 'create';
      const yearFolder = carpetaPeriodoListas_(api,folder,year,create);
      monthFolder = yearFolder && carpetaPeriodoListas_(api,yearFolder,month,create);
      if (monthFolder) current = buscarCopiaListas_(api,monthFolder,request.key);
    }
    const existing = legacy || current;

    if (existing) {
      if (!existing.ownedByMe || existing.mimeType !== mimeType) throw new Error('Propietario de respaldo inesperado.');
      comprobarPrivacidadListas_(api,existing.id);
      if (request.action === 'create') return {created:false};
      const media = llamarDriveListas_(api + 'files/' + existing.id + '?alt=media',undefined,isWorkbook).body;
      return isWorkbook ? {contentBase64:Utilities.base64Encode(media)} : media;
    }
    if (request.action === 'read') return {contentBase64:null};
    if (typeof request.contentBase64 !== 'string' || request.contentBase64.length > 1400000 ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(request.contentBase64)) throw new Error('Contenido de respaldo inválido.');
    const boundary = 'listas_' + Utilities.getUuid();
    const metadata = {name:isWorkbook ? request.displayName : filename,parents:[monthFolder],mimeType,
      appProperties:{listasVersion:request.key}};
    const prefix = '--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+
      JSON.stringify(metadata)+'\r\n--'+boundary+'\r\nContent-Type: '+mimeType+'\r\n\r\n';
    const suffix = '\r\n--'+boundary+'--';
    const payload = isWorkbook
      ? Utilities.newBlob(prefix).getBytes().concat(Utilities.base64Decode(request.contentBase64),
        Utilities.newBlob(suffix).getBytes())
      : prefix + JSON.stringify({contentBase64:request.contentBase64}) + suffix;
    llamarDriveListas_('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',{
      method:'post',contentType:'multipart/related; boundary='+boundary,payload,
    });
    return {created:true};
  } finally { lock.releaseLock(); }
}

function buscarCopiaListas_(api,folder,key) {
  const filter = "'" + folder + "' in parents and trashed=false and appProperties has { key='listasVersion' and value='" + key + "' }";
  const found = llamarDriveListas_(api + 'files?q=' + encodeURIComponent(filter) +
    '&fields=nextPageToken,files(id,ownedByMe,mimeType)&pageSize=2').body;
  if (found.nextPageToken || found.files.length > 1) throw new Error('Referencia de respaldo duplicada.');
  return found.files[0] || null;
}

function carpetaPeriodoListas_(api,parent,name,create) {
  const mimeType = 'application/vnd.google-apps.folder';
  const filter = "'" + parent + "' in parents and trashed=false and mimeType='" + mimeType + "' and name='" + name + "'";
  const fields = 'id,ownedByMe,parents,capabilities(canAddChildren)';
  const found = llamarDriveListas_(api + 'files?q=' + encodeURIComponent(filter) +
    '&fields=' + encodeURIComponent('nextPageToken,files('+fields+')')+'&pageSize=2').body;
  if (found.nextPageToken || found.files.length > 1) throw new Error('La carpeta de período es ambigua.');
  if (!found.files.length && !create) return null;
  const folder = found.files[0] || llamarDriveListas_(api+'files?fields='+encodeURIComponent(fields),{
    method:'post',contentType:'application/json',payload:JSON.stringify({name,mimeType,parents:[parent]}),
  }).body;
  if (!folder.ownedByMe || folder.parents?.length !== 1 || folder.parents[0] !== parent ||
      !folder.capabilities?.canAddChildren) throw new Error('No se pudo acreditar la carpeta privada del período.');
  comprobarPrivacidadListas_(api,folder.id);
  return folder.id;
}

function comprobarPrivacidadListas_(api,id) {
  const body = llamarDriveListas_(api+'files/'+id+'/permissions?fields=nextPageToken,permissions(type,role)').body;
  if (body.nextPageToken || body.permissions.length !== 1 ||
      body.permissions[0].type !== 'user' || body.permissions[0].role !== 'owner') {
    throw new Error('El respaldo requiere acceso restringido al propietario.');
  }
}

function llamarDriveListas_(url,options,asBytes = false) {
  const response = UrlFetchApp.fetch(url,{
    ...options, headers:{Authorization:'Bearer '+ScriptApp.getOAuthToken()},
    followRedirects:false,muteHttpExceptions:true,
  });
  if (response.getResponseCode() < 200 || response.getResponseCode() >= 300) {
    throw new Error('Drive no confirmó la operación.');
  }
  return {body:asBytes ? response.getContent() : JSON.parse(response.getContentText())};
}

function doPost(event) {
  const reply = value => ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
  let verified;
  try {
    verified = verificarSobreFirmadoListas_(event,'backup','LISTAS_BACKUP_HMAC',1450000);
  } catch (_) { return reply({ok:false}); }
  const {nonce,request,sign} = verified;
  let result;
  try {
    result = procesarRespaldoListas_(request);
  } catch (error) {
    const codes = {
      'Falta destino de respaldo.':'destination_missing',
      'Destino no disponible para el escritor.':'destination_unavailable',
      'El respaldo requiere acceso restringido al propietario.':'privacy',
      'La carpeta de período es ambigua.':'period_folder',
      'No se pudo acreditar la carpeta privada del período.':'period_folder',
      'Referencia de respaldo duplicada.':'duplicate',
      'Propietario de respaldo inesperado.':'file_metadata',
      'Drive no confirmó la operación.':'drive_request',
    };
    result = {error:Object.hasOwn(codes,error?.message) ? codes[error.message] : 'writer_operation'};
  }
  const payload = JSON.stringify(result);
  return reply({nonce,payload,signature:sign(['listas-backup-response',nonce,payload].join('\n'))});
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
