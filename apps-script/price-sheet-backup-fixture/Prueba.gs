function crearCarpetaPruebaListas() {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const query = "trashed=false and appProperties has { key='naveFixture' and value='lista-folder-v1' }";
    const found = Drive.Files.list({q:query,fields:'nextPageToken,files(id,ownedByMe)',pageSize:2});
    if (found.nextPageToken || found.files.length > 1) throw new Error('Carpeta de prueba duplicada.');
    const folder = found.files[0] || Drive.Files.create({
      name:'NAVE.Plan - Prueba privada de respaldo',
      mimeType:'application/vnd.google-apps.folder',
      appProperties:{naveFixture:'lista-folder-v1'},
    },null,{fields:'id,ownedByMe'});
    verificarPrivacidadPruebaListas_(folder);
    console.log('Carpeta de prueba privada creada o recuperada. Moverla desde Mi unidad al destino autorizado.');
  } finally { lock.releaseLock(); }
}

function verificarCarpetaYRespaldoListas() {
  const parent = PropertiesService.getScriptProperties().getProperty('LISTAS_BACKUP_FOLDER_ID');
  if (!parent || !/^[\w-]+$/.test(parent)) throw new Error('Falta configurar el padre esperado.');
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const query = "trashed=false and appProperties has { key='naveFixture' and value='lista-folder-v1' }";
    const found = Drive.Files.list({q:query,fields:'nextPageToken,files(id,ownedByMe,parents,capabilities(canAddChildren))',pageSize:2});
    if (found.nextPageToken || found.files.length !== 1) throw new Error('Debe existir una sola carpeta de prueba.');
    const folder = found.files[0];
    verificarPrivacidadPruebaListas_(folder);
    if (!folder.parents || folder.parents.length !== 1 || folder.parents[0] !== parent ||
        !folder.capabilities.canAddChildren) throw new Error('Padre esperado o permiso de escritura no acreditado.');

    const content = Utilities.newBlob('NAVE-010 fixture privado v1\n','text/plain','nave010-fixture.txt');
    const fileQuery = "'" + folder.id + "' in parents and trashed=false and appProperties has { key='naveFixture' and value='lista-file-v1' }";
    const copies = Drive.Files.list({q:fileQuery,fields:'nextPageToken,files(id,ownedByMe)',pageSize:2});
    if (copies.nextPageToken || copies.files.length > 1) throw new Error('Archivo de prueba duplicado.');
    const file = copies.files[0] || Drive.Files.create({
      name:content.getName(),parents:[folder.id],appProperties:{naveFixture:'lista-file-v1'},
    },content,{fields:'id,ownedByMe'});
    verificarPrivacidadPruebaListas_(file);
    const after = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' +
      encodeURIComponent(file.id) + '?alt=media', {
      headers:{Authorization:'Bearer ' + ScriptApp.getOAuthToken()},
      followRedirects:false,
      muteHttpExceptions:true,
    });
    if (after.getResponseCode() !== 200) throw new Error('La relectura REST de Drive no devolvió HTTP 200.');
    const digest = bytes => Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,bytes));
    if (digest(content.getBytes()) !== digest(after.getContent())) throw new Error('La relectura no coincide.');
    console.log(JSON.stringify({padreCoincide:true,privado:true,hashCoincide:true,archivoReutilizado:copies.files.length===1}));
  } finally { lock.releaseLock(); }
}

function verificarPrivacidadPruebaListas_(file) {
  const result = Drive.Permissions.list(file.id,{fields:'nextPageToken,permissions(type,role)'});
  if (!file.ownedByMe || result.nextPageToken || result.permissions.length !== 1 ||
      result.permissions[0].type !== 'user' || result.permissions[0].role !== 'owner') {
    throw new Error('El objeto no es privado y propio.');
  }
}
