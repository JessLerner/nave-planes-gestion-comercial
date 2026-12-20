// Sólo confirmaciones observadas desde esta versión. No inferir el modo del día de agenda.
function automaticEvidence(previous, attempt, confirmedAt) {
  if (attempt.mode !== 'scheduled' || !attempt.scheduledDay ||
      !Number.isFinite(Date.parse(attempt.extractedAt)) || !Number.isFinite(Date.parse(confirmedAt)) ||
      !/^\d{4}-\d\d-\d\d$/.test(attempt.periodStart) || !/^\d{4}-\d\d-\d\d$/.test(attempt.periodEnd)) return {};
  const record = {
    extractedAt: new Date(attempt.extractedAt).toISOString(),
    confirmedAt: new Date(confirmedAt).toISOString(),
    start: attempt.periodStart, end: attempt.periodEnd,
    version: attempt.connectorVersion ?? null,
  };
  // La conciliación puede volver a confirmar el mismo intento tras un reinicio.
  const last = previous?.last;
  if (last && last.extractedAt === record.extractedAt && last.start === record.start && last.end === record.end) return {};
  return {automaticHistory: {first: previous?.first ?? record, last: record}};
}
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
// Only open a missing page once per day. Never log in or reload an existing NAVE form.
async function prepareDailyTabs(tabs,foxCandidates,day) {
  const keys = ['openedNaveDay','openedFoxDay'];
  const opened = await chrome.storage.local.get(keys);
  const nave = 'https://gestioncomercial.naveplan.workers.dev/';
  const report = 'https://foxcrm.net/app/reporte_cartera_leads.php';
  const urls = [];
  if (!hasNaveConnection() && !tabs.some(t => t.url?.startsWith(nave)) && opened.openedNaveDay !== day)
    urls.push(['openedNaveDay',nave]);
  if (!foxCandidates.length && opened.openedFoxDay !== day) urls.push(['openedFoxDay',report]);
  for (const [key,url] of urls) {
    const created = await chrome.tabs.create({url,active:false});
    await chrome.storage.local.set({[key]:day});
    if (url === report) foxCandidates.push(created);
  }
  if (urls.length) {
    for (let i=0;i<20;i++) {
      await new Promise(resolve=>setTimeout(resolve,500));
      if (!hasNaveConnection()) continue;
      for (const tab of foxCandidates) {
        try { if ((await chrome.tabs.sendMessage(tab.id,{type:'inspect-fox-report'}))?.ready) return; } catch {}
      }
    }
  }
}
async function syncFoxNow(mode = 'manual', scheduledDay = null) {
  if (foxSyncRunning) return {success:false, message:'Ya hay una sincronización en curso.'};
  foxSyncRunning = true;
  try {
    const settings = await chrome.storage.local.get(['start','end','periodMode','pendingImport','lastScheduledSuccess','automaticHistory']);
    if (settings.pendingImport) return {success:false, message:'Hay una importación sin confirmar. Revisá el último corte antes de habilitar otro intento.'};
    if (scheduledDay && settings.lastScheduledSuccess === scheduledDay) return {success:false,message:'Ya se confirmó el corte de hoy.'};
    if (mode === 'manual' && settings.periodMode === 'custom') return {success:false,message:'Seleccioná Mes vigente para sincronizar.'};
    const period = foxPeriod({...settings,periodMode:'current-month'});
    const reportMode = 'official_month';
    if (!period.start || !period.end || period.start > period.end) return {success:false, message:'Configurá un período válido.'};
    const tabs = await chrome.tabs.query({});
    const foxCandidates = tabs.filter(tab => { try { const url=new URL(tab.url || ''); return url.origin==='https://foxcrm.net' && url.pathname==='/app/reporte_cartera_leads.php'; } catch { return false; } });
    if (mode === 'scheduled') await prepareDailyTabs(tabs,foxCandidates,scheduledDay);
    let fox;
    for (const tab of foxCandidates) { try { if ((await chrome.tabs.sendMessage(tab.id,{type:'inspect-fox-report'}))?.ready) {fox=tab;break;} } catch {} }
    if (!fox) return {success:false, message:'Sesión Fox vencida o reporte no disponible. Iniciá sesión y abrí el reporte.'};
    const health = hasNaveConnection() && await checkNaveSession();
    if (!health?.ready) return {success:false, message:'Sesión de NAVE.Plan vencida o no disponible. Iniciá sesión como Administración.'};
    if (mode === 'scheduled' && !health.autoDaySupported)
      return {success:false,message:'Actualizá la pestaña de NAVE.Plan para habilitar el relevo.'};
    await reloadFoxTab(fox.id);
    try {
      if (!(await chrome.tabs.sendMessage(fox.id,{type:'inspect-fox-report'}))?.ready) return {success:false, message:'Sesión Fox vencida o reporte no disponible. Iniciá sesión y abrí el reporte.'};
    } catch { return {success:false, message:'Sesión Fox vencida o reporte no disponible. Iniciá sesión y abrí el reporte.'}; }
    const capture = await chrome.tabs.sendMessage(fox.id,{type:'capture-current-report',start:period.start,end:period.end});
    if (!capture?.report?.base64) return {success:false, message:capture?.message || 'No se pudo capturar el reporte.'};
    // Persist only the attempt metadata. If the popup or browser disappears,
    // an unknown outcome must be checked before any subsequent submission.
    if (!(await checkNaveSession())?.ready) return {success:false, message:'Sesión de NAVE.Plan vencida. Iniciá sesión como Administración.'};
    if (scheduledDay && argentinaDay() !== scheduledDay) return {success:false,message:'Cambió el día durante la captura. Se descartó el reporte.'};
    if (mode === 'scheduled' && !(await chrome.storage.local.get(['auto'])).auto) return {success:false,message:'Agenda desactivada.'};
    const attempt = {periodStart:period.start,periodEnd:period.end,extractedAt:capture.extractedAt,scheduledDay,reportMode,mode,
      connectorVersion: chrome.runtime?.getManifest?.().version ?? null};
    await chrome.storage.local.set({pendingImport:{...attempt, confirmationProtocol:2}});
    const result = await sendNaveReport({base64:capture.report.base64,periodStart:period.start,periodEnd:period.end,extractedAt:capture.extractedAt,reportMode,...(mode === 'scheduled' ? {autoDay:scheduledDay} : {})});
    if (!result?.success || !result.runId || !Number.isInteger(result.stored) || result.stored <= 0) return {success:false, message:result?.message || 'No se confirmó la importación. Verificá el último corte antes de reintentar.'};
    // Ambas confirmaciones invalidan el pendiente en la misma escritura.
    // Si el worker termina antes de remove, null ya impide volver a conciliarlo.
    const at = new Date().toISOString();
    await chrome.storage.local.set({pendingImport:null,...(result.alreadyCovered ? {} : automaticEvidence(settings.automaticHistory, attempt, at)),lastSuccess:{at,stored:result.stored,runId:result.runId,mode:result.alreadyCovered?'covered':mode,period},...(scheduledDay ? {lastScheduledSuccess:scheduledDay, pendingScheduledDay:null} : {})});
    await chrome.storage.local.remove('pendingImport');
    return {success:true,stored:result.stored,runId:result.runId};
  } catch {
    return {success:false, message:'No se confirmó la importación. Verificá el último corte antes de reintentar.'};
  } finally { foxSyncRunning = false; }
}
// Los pendientes heredados no comparten un identificador de intento con el recibo.
// Dos perfiles pueden tener la misma extracción. La coincidencia sólo orienta al operador.
function legacyReview({pendingImport: pending, automaticHistory, lastSuccess}) {
  const last = automaticHistory?.last;
  const similar = last && lastSuccess?.runId && pending.mode === 'scheduled' &&
    lastSuccess.mode === 'scheduled' && last.confirmedAt === lastSuccess.at &&
    last.extractedAt === pending.extractedAt && last.start === pending.periodStart &&
    last.end === pending.periodEnd && last.version === pending.connectorVersion;
  const hint = similar ? 'Hay un recibo local parecido, sin vínculo verificable.' :
    'No hay un identificador compartido que confirme este intento.';
  return {success:false, message:hint +
    ' Se conserva el pendiente. Pedí a Administración verificar el intento original sin borrar ni reenviar.'};
}
async function resolvePendingImport() {
  if (foxSyncRunning) return {success:false,message:'Sincronización en curso.'};
  foxSyncRunning = true;
  try {
    const state = await chrome.storage.local.get(['pendingImport','automaticHistory','lastSuccess']);
    const {pendingImport, automaticHistory} = state;
    if (!pendingImport) return {success:true, message:'No hay importaciones pendientes.'};
    if (pendingImport.confirmationProtocol !== 2) return legacyReview(state);
    if (!hasNaveConnection() || !(await checkNaveSession())?.ready) return {success:false, message:'Iniciá sesión en NAVE.Plan para comprobar la importación pendiente.'};
    const {confirmationProtocol, ...metadata} = pendingImport;
    const result = await checkPersistedReport(metadata);
    if (!result?.found || !Number.isInteger(result.stored) || result.stored <= 0 || !Number.isFinite(Date.parse(result.importedAt))) return {success:false, message:'No se pudo verificar la importación. Consultá la corrida persistida antes de cualquier reintento.'};
    await chrome.storage.local.set({pendingImport:null,...automaticEvidence(automaticHistory, pendingImport, result.importedAt),lastSuccess:{at:result.importedAt,stored:result.stored,mode:pendingImport.mode,verifiedBy:'cut-metadata'},...(pendingImport.scheduledDay ? {lastScheduledSuccess:pendingImport.scheduledDay,pendingScheduledDay:pendingImport.scheduledDay === argentinaDay() ? null : argentinaDay()} : {})});
    await chrome.storage.local.remove('pendingImport');
    return {success:true, message:'El último corte coincide con la extracción pendiente; no se enviará de nuevo.'};
  } finally { foxSyncRunning = false; }
}
