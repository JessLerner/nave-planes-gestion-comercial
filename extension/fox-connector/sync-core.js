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
async function syncFoxNow() {
  if (foxSyncRunning) return {success:false, message:'Ya hay una sincronización en curso.'};
  foxSyncRunning = true;
  try {
    const settings = await chrome.storage.local.get(['start','end','pendingImport']);
    if (settings.pendingImport) return {success:false, message:'Hay una importación sin confirmar. Revisá el último corte antes de habilitar otro intento.'};
    if (!settings.start || !settings.end || settings.start > settings.end) return {success:false, message:'Configurá un período válido.'};
    const tabs = await chrome.tabs.query({});
    const foxCandidates = tabs.filter(tab => { try { const url=new URL(tab.url || ''); return url.origin==='https://foxcrm.net' && url.pathname==='/app/reporte_cartera_leads.php'; } catch { return false; } });
    const naveCandidates = tabs.filter(tab => { try { return new URL(tab.url || '').origin==='https://gestioncomercial.naveplan.workers.dev'; } catch { return false; } });
    let fox, nave;
    for (const tab of foxCandidates) { try { if ((await chrome.tabs.sendMessage(tab.id,{type:'inspect-fox-report'}))?.ready) {fox=tab;break;} } catch {} }
    for (const tab of naveCandidates) { try { if ((await chrome.tabs.sendMessage(tab.id,{type:'navefox:probe'}))?.ready) {nave=tab;break;} } catch {} }
    if (!fox || !nave) return {success:false, message:'Abrí Fox y NAVE.Plan con sesión de Administración y recargá ambas páginas.'};
    await reloadFoxTab(fox.id);
    const capture = await chrome.tabs.sendMessage(fox.id,{type:'capture-current-report',start:settings.start,end:settings.end});
    if (!capture?.report?.base64) return {success:false, message:capture?.message || 'No se pudo capturar el reporte.'};
    // Persist only the attempt metadata. If the popup or browser disappears,
    // an unknown outcome must be checked before any subsequent submission.
    await chrome.storage.local.set({pendingImport:{periodStart:settings.start,periodEnd:settings.end,extractedAt:capture.extractedAt}});
    const result = await chrome.tabs.sendMessage(nave.id,{type:'navefox:deliver-report',base64:capture.report.base64,periodStart:settings.start,periodEnd:settings.end,extractedAt:capture.extractedAt});
    if (!result?.success || !result.runId) return {success:false, message:result?.message || 'No se confirmó la importación. Verificá el último corte antes de reintentar.'};
    await chrome.storage.local.set({lastSuccess:{at:new Date().toISOString(),stored:result.stored}});
    await chrome.storage.local.remove('pendingImport');
    return {success:true,stored:result.stored};
  } catch {
    return {success:false, message:'No se confirmó la importación. Verificá el último corte antes de reintentar.'};
  } finally { foxSyncRunning = false; }
}
