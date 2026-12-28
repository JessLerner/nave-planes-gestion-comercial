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
const foxReportUrl = 'https://foxcrm.net/app/reporte_cartera_leads.php';
const foxLoginPath = '/app/login.php';

function foxTabPath(tab) {
  if (tab.incognito || tab.id == null) return '';
  try {
    const url = new URL(tab.pendingUrl || tab.url || '');
    return url.origin === 'https://foxcrm.net' && url.pathname.startsWith('/app/') ? url.pathname : '';
  } catch { return ''; }
}

async function prepareScheduledFoxTab(tabs, day) {
  const reportPath = new URL(foxReportUrl).pathname;
  const foxTabs = tabs.filter(foxTabPath);
  const {reportTabId,openedFoxDay} = await chrome.storage.local.get(['reportTabId','openedFoxDay']);
  const reusable = foxTabs.filter(tab => foxTabPath(tab) !== foxLoginPath)
    .sort((left,right) => {
      const priority = tab => (foxTabPath(tab) === reportPath ? 4 : 0)
        + (tab.id === reportTabId ? 2 : 0) + (tab.active ? 0 : 1);
      return priority(right) - priority(left);
    })[0];
  if (reusable) {
    await chrome.storage.local.set({reportTabId:reusable.id});
    if (foxTabPath(reusable) === reportPath) {
      await reloadFoxTab(reusable.id);
    } else {
      await chrome.tabs.update(reusable.id,{url:foxReportUrl});
    }
    return reusable.id;
  }
  // A login tab means the operator needs to sign in. Never open more Fox tabs.
  if (foxTabs.length || openedFoxDay === day) return null;
  await chrome.storage.local.set({openedFoxDay:day});
  const opened = await chrome.tabs.create({url:foxReportUrl,active:false});
  await chrome.storage.local.set({reportTabId:opened.id});
  return opened.id;
}

async function waitForFoxReport(tabId) {
  if (tabId == null) return false;
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      if ((await chrome.tabs.sendMessage(tabId,{type:'inspect-fox-report'}))?.ready) return true;
    } catch { /* content script is not ready yet */ }
    await new Promise(resolve => setTimeout(resolve,500));
  }
  return false;
}
async function syncFoxNow(mode = 'manual', scheduledDay = null) {
  if (foxSyncRunning) return {success:false, message:'Ya hay una sincronización en curso.'};
  foxSyncRunning = true;
  try {
    const settings = await chrome.storage.local.get(['start','end','periodMode','pendingImport','lastScheduledSuccess','automaticHistory','connectorCredential']);
    if (settings.pendingImport) return {success:false, message:'Hay una importación sin confirmar. Revisá el último corte antes de habilitar otro intento.'};
    if (scheduledDay && settings.lastScheduledSuccess === scheduledDay) return {success:false,message:'Ya se confirmó el corte de hoy.'};
    if (mode === 'manual' && settings.periodMode === 'custom') return {success:false,message:'Seleccioná Mes vigente para sincronizar.'};
    const period = foxPeriod({...settings,periodMode:'current-month'});
    const reportMode = 'official_month';
    if (!period.start || !period.end || period.start > period.end) return {success:false, message:'Configurá un período válido.'};
    if (mode === 'scheduled') {
      const ready = await foxConnectorRequest(settings.connectorCredential);
      if (!ready?.success) return ready;
    }
    const tabs = await chrome.tabs.query({});
    let tabId;
    if (mode === 'scheduled') {
      tabId = await prepareScheduledFoxTab(tabs,scheduledDay);
    } else {
      if (!hasNaveConnection() || !(await checkNaveSession())?.ready) {
        return {success:false,message:'Sesión de NAVE.Plan vencida o no disponible. Iniciá sesión como Administración.'};
      }
      const reportPath = new URL(foxReportUrl).pathname;
      for (const tab of tabs.filter(candidate => foxTabPath(candidate) === reportPath)) {
        try {
          if ((await chrome.tabs.sendMessage(tab.id,{type:'inspect-fox-report'}))?.ready) {
            tabId = tab.id;
            break;
          }
        } catch { /* another report tab may be ready */ }
      }
      if (tabId != null) await reloadFoxTab(tabId);
    }
    if (!(await waitForFoxReport(tabId))) {
      return {success:false,message:'Sesión Fox vencida o reporte no disponible. Iniciá sesión en Fox.'};
    }
    const capture = await chrome.tabs.sendMessage(tabId,{type:'capture-current-report',start:period.start,end:period.end});
    if (!capture?.report?.base64) return {success:false, message:capture?.message || 'No se pudo capturar el reporte.'};
    // Persist only the attempt metadata. If the popup or browser disappears,
    // an unknown outcome must be checked before any subsequent submission.
    if (mode === 'manual' && !(await checkNaveSession())?.ready) return {success:false, message:'Sesión de NAVE.Plan vencida. Iniciá sesión como Administración.'};
    if (scheduledDay && argentinaDay() !== scheduledDay) return {success:false,message:'Cambió el día durante la captura. Se descartó el reporte.'};
    if (mode === 'scheduled' && !(await chrome.storage.local.get(['auto'])).auto) return {success:false,message:'Agenda desactivada.'};
    const attempt = {periodStart:period.start,periodEnd:period.end,extractedAt:capture.extractedAt,scheduledDay,reportMode,mode,
      connectorVersion: chrome.runtime?.getManifest?.().version ?? null};
    const report = {base64:capture.report.base64,periodStart:period.start,periodEnd:period.end,extractedAt:capture.extractedAt,reportMode};
    let result;
    if (mode === 'scheduled') {
      const attemptId = crypto.randomUUID();
      await chrome.storage.local.set({pendingImport:{...attempt,attemptId,confirmationProtocol:3}});
      result = await foxConnectorRequest(settings.connectorCredential,{report:{...report,attemptId,autoDay:scheduledDay}});
      // Only an explicit rejection proves this request did not write a cut.
      if (result.rejected) await chrome.storage.local.remove('pendingImport');
    } else {
      await chrome.storage.local.set({pendingImport:{...attempt,confirmationProtocol:2}});
      result = await sendNaveReport(report);
    }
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
    if (pendingImport.confirmationProtocol === 3) {
      const {connectorCredential} = await chrome.storage.local.get('connectorCredential');
      const receipt = await foxConnectorRequest(connectorCredential,{receipt:pendingImport});
      if (!receipt?.found || !receipt.runId || !Number.isInteger(receipt.stored) || receipt.stored <= 0 ||
          !Number.isFinite(Date.parse(receipt.importedAt))) {
        return {success:false,message:receipt?.message || 'Todavía no hay un comprobante verificable. Se conserva el pendiente.'};
      }
      await chrome.storage.local.set({
        pendingImport:null, pendingScheduledDay:null, lastScheduledSuccess:pendingImport.scheduledDay,
        ...(receipt.alreadyCovered ? {} : automaticEvidence(automaticHistory,pendingImport,receipt.importedAt)),
        lastSuccess:{at:receipt.importedAt,stored:receipt.stored,runId:receipt.runId,mode:receipt.alreadyCovered?'covered':'scheduled'},
      });
      await chrome.storage.local.remove('pendingImport');
      return {success:true, message:'Se verificó la corrida automática.'};
    }
    if (pendingImport.confirmationProtocol !== 2) return legacyReview(state);
    const {connectorCredential} = await chrome.storage.local.get('connectorCredential');
    let result = connectorCredential
      ? await foxConnectorRequest(connectorCredential,{legacyReceipt:pendingImport}).catch(()=>null)
      : null;
    if (!result?.found) {
      if (!hasNaveConnection() || !(await checkNaveSession())?.ready) {
        return {success:false,message:'No hay un comprobante exacto del corte anterior. Se conserva el pendiente.'};
      }
      const {confirmationProtocol, ...metadata} = pendingImport;
      result = await checkPersistedReport(metadata);
    }
    if (!result?.found || !Number.isInteger(result.stored) || result.stored <= 0 || !Number.isFinite(Date.parse(result.importedAt))) return {success:false, message:'No se pudo verificar la importación. Consultá la corrida persistida antes de cualquier reintento.'};
    await chrome.storage.local.set({pendingImport:null,...automaticEvidence(automaticHistory, pendingImport, result.importedAt),lastSuccess:{at:result.importedAt,stored:result.stored,mode:pendingImport.mode,verifiedBy:'cut-metadata',...(result.runId ? {runId:result.runId} : {})},...(pendingImport.scheduledDay ? {lastScheduledSuccess:pendingImport.scheduledDay,pendingScheduledDay:pendingImport.scheduledDay === argentinaDay() ? null : argentinaDay()} : {})});
    await chrome.storage.local.remove('pendingImport');
    return {success:true, message:'El último corte coincide con la extracción pendiente; no se enviará de nuevo.'};
  } finally { foxSyncRunning = false; }
}
