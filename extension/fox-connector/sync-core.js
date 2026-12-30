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
let foxSyncProgress = null;
async function sendFoxBatches(credential, report, metadata) {
  foxSyncProgress = 'Leyendo el archivo de Fox…';
  const bytes = Uint8Array.from(atob(report.base64), character => character.charCodeAt(0));
  let preview;
  try { preview = await FoxReportParser.parseFoxLeadReport(new File([bytes], 'reporte-fox.xls')); }
  catch { return {success:false,message:'No se pudo leer el reporte de Fox.'}; }
  const {rows, invalidRows, sha256} = preview;
  if (invalidRows || !rows.length || rows.length > 20000) return {success:false,message:'El reporte Fox contiene filas inválidas o supera el máximo permitido.'};
  const batchSize = 100;
  const batches = Math.ceil(rows.length / batchSize);
  for (let batch = 0; batch < batches; batch++) {
    foxSyncProgress = `Enviando lote ${batch + 1} de ${batches}…`;
    const result = await foxConnectorRequest(credential,{report:{
      action:'batch', attemptId:metadata.attemptId, batch, leads:rows.slice(batch * batchSize, (batch + 1) * batchSize),
    }});
    if (!result?.success) return result;
  }
  foxSyncProgress = 'Publicando la cartera completa…';
  return foxConnectorRequest(credential,{report:{
    action:'publish', ...metadata, periodStart:report.periodStart, periodEnd:report.periodEnd,
    extractedAt:report.extractedAt, fileHash:sha256, rows:rows.length, batches,
  }});
}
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
  const {reportTabId,openedFoxSlot} = await chrome.storage.local.get(['reportTabId','openedFoxSlot']);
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
  if (foxTabs.length || openedFoxSlot === day) return null;
  await chrome.storage.local.set({openedFoxSlot:day});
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
async function syncFoxNow(mode = 'manual', scheduledDay = null, slot = null) {
  if (foxSyncRunning) return {success:false, message:'Ya hay una sincronización en curso.'};
  foxSyncRunning = true;
  foxSyncProgress = 'Abriendo el reporte de Fox…';
  try {
    const settings = await chrome.storage.local.get(['start','end','periodMode','pendingImport','automaticHistory','connectorCredential','unconfirmedImports']);
    const direct = mode !== 'manual';
    if (settings.pendingImport) {
      const unconfirmedImports = [...(settings.unconfirmedImports ?? []), settings.pendingImport].slice(-50);
      await chrome.storage.local.set({unconfirmedImports,pendingImport:null});
    }
    const period = foxPeriod({...settings,periodMode:'current-month'});
    const reportMode = 'official_month';
    if (!period.start || !period.end || period.start > period.end) return {success:false, message:'Configurá un período válido.'};
    if (direct) {
      const ready = await foxConnectorRequest(settings.connectorCredential);
      if (!ready?.success) return ready;
    }
    const tabs = await chrome.tabs.query({});
    let tabId;
    if (direct) {
      tabId = await prepareScheduledFoxTab(tabs,slot ? scheduledDay+'T'+slot : 'manual:'+Date.now());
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
    foxSyncProgress = 'Extrayendo el reporte de Fox…';
    const capture = await chrome.tabs.sendMessage(tabId,{type:'capture-current-report',start:period.start,end:period.end});
    if (!capture?.report?.base64) return {success:false, message:capture?.message || 'No se pudo capturar el reporte.'};
    // Persist only attempt metadata. The next run archives an unresolved attempt and extracts a fresh report.
    if (mode === 'manual' && !(await checkNaveSession())?.ready) return {success:false, message:'Sesión de NAVE.Plan vencida. Iniciá sesión como Administración.'};
    if (scheduledDay && argentinaDay() !== scheduledDay) return {success:false,message:'Cambió el día durante la captura. Se descartó el reporte.'};
    if (mode === 'scheduled' && !(await chrome.storage.local.get(['auto'])).auto) return {success:false,message:'Agenda desactivada.'};
    const attempt = {periodStart:period.start,periodEnd:period.end,extractedAt:capture.extractedAt,scheduledDay,slot,reportMode,mode:mode === "device-manual" ? "manual" : mode,
      connectorVersion: chrome.runtime?.getManifest?.().version ?? null};
    const report = {base64:capture.report.base64,periodStart:period.start,periodEnd:period.end,extractedAt:capture.extractedAt,reportMode};
    let result;
    if (direct) {
      const attemptId = crypto.randomUUID();
      await chrome.storage.local.set({pendingImport:{...attempt,attemptId,confirmationProtocol:3}});
      result = await sendFoxBatches(settings.connectorCredential,report,{attemptId,...(mode === 'scheduled' ? {autoDay:scheduledDay,...(slot ? {slot} : {})} : {manual:true})});
      // Only an explicit rejection proves this request did not write a cut.
      if (result.rejected) await chrome.storage.local.remove('pendingImport');
    } else {
      await chrome.storage.local.set({pendingImport:{...attempt,confirmationProtocol:2}});
      result = await sendNaveReport(report);
    }
    if (!result?.success || !result.runId || !Number.isInteger(result.stored) || result.stored <= 0) return {success:false, message:result?.message || 'No se confirmó la importación. La próxima corrida usará un reporte nuevo.'};
    // Ambas confirmaciones invalidan el pendiente en la misma escritura.
    // Si el worker termina antes de remove, null ya impide volver a conciliarlo.
    const at = new Date().toISOString();
    await chrome.storage.local.set({pendingImport:null,...(result.alreadyCovered ? {} : automaticEvidence(settings.automaticHistory, attempt, at)),lastSuccess:{at,stored:result.stored,runId:result.runId,mode:result.alreadyCovered?'covered':attempt.mode,period},...(scheduledDay ? {lastScheduledSuccess:scheduledDay, pendingScheduledDay:null} : {})});
    await chrome.storage.local.remove('pendingImport');
    return {success:true,stored:result.stored,runId:result.runId};
  } catch {
    return {success:false, message:'No se confirmó la importación. La próxima corrida usará un reporte nuevo.'};
  } finally { foxSyncRunning = false; foxSyncProgress = null; }
}
