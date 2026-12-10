let foxSyncRunning = false;
async function reloadFoxTab(tabId) {
  let listener, timer;
  const loaded = new Promise((resolve,reject) => {
    listener = (id, change) => { if (id === tabId && change.status === 'complete') resolve(); };
    chrome.tabs.onUpdated.addListener(listener);
    timer = setTimeout(() => reject(new Error('Fox no terminó de cargar.')), 30000);
  });
  try { await chrome.tabs.reload(tabId); await loaded; }
  finally { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(listener); }
}
async function syncFoxNow(mode = 'manual', scheduledDay = null) {
  if (foxSyncRunning) return {success:false, message:'Ya hay una sincronización en curso.'};
  foxSyncRunning = true;
  try {
    const settings = await chrome.storage.local.get(['start','end','periodMode','pendingImport','manualImportUsed']);
    if (settings.pendingImport) return {success:false, message:'Hay una importación sin confirmar. Revisá el último corte antes de habilitar otro intento.'};
    if (mode === 'manual' && settings.manualImportUsed) return {success:false, message:'La única importación manual autorizada ya fue enviada.'};
    const period = foxPeriod(settings);
    const reportMode = settings.periodMode === 'custom' ? 'custom' : 'official_month';
    if (!period.start || !period.end || period.start > period.end) return {success:false, message:'Configurá un período válido.'};
    const tabs = await chrome.tabs.query({});
    const foxCandidates = tabs.filter(tab => { try { const url=new URL(tab.url || ''); return url.origin==='https://foxcrm.net' && url.pathname==='/app/reporte_cartera_leads.php'; } catch { return false; } });
    let fox;
    for (const tab of foxCandidates) { try { if ((await chrome.tabs.sendMessage(tab.id,{type:'inspect-fox-report'}))?.ready) {fox=tab;break;} } catch {} }
    if (!fox) return {success:false, message:'Sesión Fox vencida o reporte no disponible. Iniciá sesión y abrí el reporte.'};
    if (!hasNaveConnection() || !(await checkNaveSession())?.ready) return {success:false, message:'Sesión de NAVE.Plan vencida o no disponible. Iniciá sesión como Administración.'};
    await reloadFoxTab(fox.id);
    try {
      if (!(await chrome.tabs.sendMessage(fox.id,{type:'inspect-fox-report'}))?.ready) return {success:false, message:'Sesión Fox vencida o reporte no disponible. Iniciá sesión y abrí el reporte.'};
    } catch { return {success:false, message:'Sesión Fox vencida o reporte no disponible. Iniciá sesión y abrí el reporte.'}; }
    const capture = await chrome.tabs.sendMessage(fox.id,{type:'capture-current-report',start:period.start,end:period.end});
    if (!capture?.report?.base64) return {success:false, message:capture?.message || 'No se pudo capturar el reporte.'};
    // Persist only the attempt metadata. If the popup or browser disappears,
    // an unknown outcome must be checked before any subsequent submission.
    if (!(await checkNaveSession())?.ready) return {success:false, message:'Sesión de NAVE.Plan vencida. Iniciá sesión como Administración.'};
    await chrome.storage.local.set({...(mode === 'manual' ? {manualImportUsed:true} : {}),pendingImport:{periodStart:period.start,periodEnd:period.end,extractedAt:capture.extractedAt,scheduledDay,reportMode}});
    const result = await sendNaveReport({base64:capture.report.base64,periodStart:period.start,periodEnd:period.end,extractedAt:capture.extractedAt,reportMode});
    if (!result?.success || !result.runId || !Number.isInteger(result.stored) || result.stored <= 0) return {success:false, message:result?.message || 'No se confirmó la importación. Verificá el último corte antes de reintentar.'};
    await chrome.storage.local.set({lastSuccess:{at:new Date().toISOString(),stored:result.stored,runId:result.runId},...(scheduledDay ? {lastScheduledSuccess:scheduledDay, pendingScheduledDay:null} : {})});
    await chrome.storage.local.remove('pendingImport');
    return {success:true,stored:result.stored};
  } catch {
    return {success:false, message:'No se confirmó la importación. Verificá el último corte antes de reintentar.'};
  } finally { foxSyncRunning = false; }
}
async function resolvePendingImport() {
  const {pendingImport} = await chrome.storage.local.get(['pendingImport']);
  if (!pendingImport) return {success:true, message:'No hay importaciones pendientes.'};
  if (!hasNaveConnection() || !(await checkNaveSession())?.ready) return {success:false, message:'Iniciá sesión en NAVE.Plan para comprobar la importación pendiente.'};
  const result = await checkPersistedReport(pendingImport);
  if (!result?.found || !Number.isInteger(result.stored) || result.stored <= 0 || !Number.isFinite(Date.parse(result.importedAt))) return {success:false, message:'No se pudo verificar la importación. Consultá la corrida persistida antes de cualquier reintento.'};
  await chrome.storage.local.set({lastSuccess:{at:result.importedAt,stored:result.stored,verifiedBy:'cut-metadata'},...(pendingImport.scheduledDay ? {lastScheduledSuccess:pendingImport.scheduledDay,pendingScheduledDay:null} : {})});
  await chrome.storage.local.remove('pendingImport');
  return {success:true, message:'El último corte coincide con la extracción pendiente; no se enviará de nuevo.'};
}
