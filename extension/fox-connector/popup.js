const time = document.getElementById('time');
const auto = document.getElementById('auto');
const start = document.getElementById('start');
const end = document.getElementById('end');
const status = document.getElementById('status');
const periodMode = document.getElementById('period-mode');
function localTime(at) {
  return new Date(at).toLocaleString('es-AR',{timeZone:FOX_TIME_ZONE,hourCycle:'h23'});
}
async function showAlarm() {
  const alarm = await chrome.alarms.get('navefox-daily');
  document.getElementById('alarm').textContent = alarm ? `Próxima comprobación · ${localTime(alarm.scheduledTime)} ART` : 'Sin alarma diaria.';
}
void showAlarm();
function selectedPeriod() { return foxPeriod({periodMode:periodMode.value,start:start.value,end:end.value}); }
function showPeriodMode() { const custom=periodMode.value==='custom'; start.disabled=!custom; end.disabled=!custom; if (!custom) { const p=selectedPeriod(); start.value=p.start; end.value=p.end; } }
periodMode.addEventListener('change',showPeriodMode);
async function findFoxReportTab() {
  const tabs = await chrome.tabs.query({});
  const candidates = tabs.filter(tab => {
    try {
      const url = new URL(tab.url || '');
      return url.origin === 'https://foxcrm.net' && url.pathname === '/app/reporte_cartera_leads.php';
    } catch { return false; }
  }).sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)));
  let missing = null;
  for (const tab of candidates) {
    if (tab.id == null) continue;
    try {
      const probe = await chrome.tabs.sendMessage(tab.id, { type: 'inspect-fox-report' });
      if (probe?.ready) return { tab, found: true, missing: [] };
      if (probe?.missing?.length) missing = probe.missing;
    } catch { /* another open report tab may have been reloaded */ }
  }
  return { tab: null, found: candidates.length > 0, missing };
}

chrome.storage.local.get(['time', 'auto', 'start', 'end', 'periodMode', 'lastSuccess','pendingImport','pendingScheduledDay','automaticHistory','dailyFailure']).then(settings => {
  showAutomaticHistory(settings.automaticHistory);
  if (typeof settings.auto !== 'boolean' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(settings.time) || settings.periodMode !== 'current-month') {
    document.getElementById('preferences-note').hidden = false;
  }
  if (settings.time) time.value = settings.time;
  auto.checked = settings.auto === true;
  if (settings.start) start.value = settings.start;
  if (settings.end) end.value = settings.end;
  periodMode.value = settings.periodMode || 'current-month'; showPeriodMode(); void refreshManualAvailability();
  if (settings.lastSuccess?.at) status.textContent = `Última importación confirmada: ${localTime(settings.lastSuccess.at)} · ${settings.lastSuccess.stored} registros.`;
  if (settings.lastSuccess?.mode) status.textContent += settings.lastSuccess.mode === 'covered' ? ' Confirmada por otro intento.' : settings.lastSuccess.mode === 'scheduled' ? ' Automática.' : ' Manual.';
  if (settings.lastSuccess?.runId) status.textContent += ' Corrida ' + settings.lastSuccess.runId;
  if (settings.pendingScheduledDay && settings.dailyFailure) {
    status.textContent += ' Último fallo automático · ' + localTime(settings.dailyFailure.at) + ' ART · ' + settings.dailyFailure.message;
  }
  if (settings.pendingImport) status.textContent += ' Hay una importación pendiente de comprobación; no se volverá a enviar.';
  else if (settings.pendingScheduledDay) status.textContent += ` Sincronización pendiente desde ${settings.pendingScheduledDay}.`;
});
document.getElementById('save').addEventListener('click', async () => {
  const period=selectedPeriod();
  if (!['current-month','custom'].includes(periodMode.value) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time.value) || !period.start || !period.end || period.start > period.end) {
    status.textContent = 'Indicá una hora y un período válido.';
    return;
  }
  await chrome.storage.local.set({ time: time.value, auto:auto.checked, periodMode:periodMode.value, start: start.value, end: end.value });
  await chrome.runtime.sendMessage({type:'navefox:reschedule'});
  document.getElementById('preferences-note').hidden = periodMode.value === 'current-month';
  await refreshManualAvailability();
  if (periodMode.value === 'current-month') {
    try {
      await chrome.storage.sync.set({foxDailyV1:{auto:auto.checked,time:time.value,periodMode:'current-month'}});
    } catch {
      await showAlarm();
      status.textContent = 'Guardado localmente. No se pudo compartir la agenda de Chrome.';
      return;
    }
  }
  await showAlarm();
  status.textContent = periodMode.value === 'custom' ? 'Período personalizado guardado. Agenda en pausa.' : 'Configuración guardada.';
});
document.getElementById('open').addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://foxcrm.net/app/reporte_cartera_leads.php' });
});
document.getElementById('check').addEventListener('click', async () => {
  const { tab, found, missing } = await findFoxReportTab();
  if (tab?.id == null) { status.textContent = missing?.length ? `No se detectaron controles: ${missing.join(', ')}.` : found ? 'Fox está abierto, pero la extensión no pudo conectarse. Recargá esa pestaña.' : 'No se encontró la pestaña del reporte Fox en este perfil de Chrome.'; return; }
  try {
    const result = await chrome.tabs.sendMessage(tab.id, { type: 'inspect-fox-report' });
    status.textContent = result?.ready ? 'Sesión y controles del reporte detectados.' : 'No se detectaron los controles del reporte. Comprobá la sesión de Fox.';
  } catch {
    status.textContent = 'No se pudo inspeccionar Fox. Recargá la página del reporte y volvé a intentar.';
  }
});
document.getElementById('check-nave').addEventListener('click', async () => {
  try {
    const result = await chrome.runtime.sendMessage({type:'navefox:check-nave'});
    status.textContent = result?.ready ? 'Conexión con NAVE.Plan detectada. No se importaron datos.' : 'Abrí NAVE.Plan con sesión de Administración y recargá la página.';
  } catch { status.textContent = 'No se pudo verificar NAVE.Plan.'; }
});
document.getElementById('export').addEventListener('click', async () => {
  const period=selectedPeriod();
  if (!period.start || !period.end || period.start > period.end) { status.textContent = 'Indicá un período válido.'; return; }
  const { tab, found, missing } = await findFoxReportTab();
  if (tab?.id == null) { status.textContent = missing?.length ? `No se detectaron controles: ${missing.join(', ')}.` : found ? 'Fox está abierto, pero la extensión no pudo conectarse. Recargá esa pestaña.' : 'No se encontró la pestaña del reporte Fox en este perfil de Chrome.'; return; }
  status.textContent = 'Actualizando el listado de Fox…';
  try {
    const result = await chrome.tabs.sendMessage(tab.id, { type: 'export-current-report', start: period.start, end: period.end });
    status.textContent = result?.message || 'No se pudo iniciar la exportación.';
  } catch { status.textContent = 'No se pudo acceder a Fox. Recargá el reporte y volvé a intentar.'; }
});

document.getElementById('capture').addEventListener('click', async () => {
  const period=selectedPeriod();
  if (!period.start || !period.end || period.start > period.end) { status.textContent = 'Indicá un período válido.'; return; }
  const { tab } = await findFoxReportTab();
  if (tab?.id == null) { status.textContent = 'Abrí y recargá el reporte Fox con tu sesión iniciada.'; return; }
  status.textContent = 'Actualizando y capturando el reporte de Fox…';
  try {
    const result = await chrome.tabs.sendMessage(tab.id, { type:'capture-current-report', start:period.start, end:period.end });
    status.textContent = result?.report?.size ? `Captura verificada (${result.report.size} bytes). Todavía no se importó en NAVE.Plan.` : result?.message || 'No se pudo capturar el reporte.';
  } catch { status.textContent = 'No se pudo acceder a Fox. Recargá el reporte y volvé a intentar.'; }
});

async function refreshManualAvailability() {
  const button = document.getElementById('sync');
  try {
    const result = await chrome.runtime.sendMessage({type:'navefox:manual-availability'});
    button.disabled = result?.allowed !== true || periodMode.value === 'custom';
  } catch {
    button.disabled = true;
  }
}
periodMode.addEventListener('change',refreshManualAvailability);
void refreshManualAvailability();

document.getElementById('sync').addEventListener('click', async () => {
  const button = document.getElementById('sync');
  const period = selectedPeriod();
  if (!period.start || !period.end || period.start > period.end) { status.textContent = 'Indicá un período válido.'; return; }
  button.disabled = true;
  try {
    await chrome.storage.local.set({periodMode:periodMode.value,start:start.value,end:end.value});
    status.textContent = 'Sincronizando con Fox y NAVE.Plan…';
    const result = await chrome.runtime.sendMessage({type:'navefox:sync-now'});
    status.textContent = result?.success ? `Importación confirmada: ${result.stored} registros. Corrida ${result.runId}.` : result?.message || 'No se confirmó la importación. Verificá el último corte antes de reintentar.';
  } catch {
    status.textContent = 'No se confirmó la importación. Verificá el último corte antes de reintentar.';
  } finally { await refreshManualAvailability(); }
});

document.getElementById('clear-pending').addEventListener('click', async () => {
  const result = await chrome.runtime.sendMessage({type:'navefox:verify-pending'});
  await refreshManualAvailability();
  status.textContent = result?.message || 'No se pudo comprobar el corte pendiente.';
});

function showAutomaticHistory(history) {
  for (const [key, label] of [['first','Primera'], ['last','Última']]) {
    const record = history?.[key];
    const target = document.getElementById(key + '-auto');
    target.textContent = label + ' · Sin confirmación registrada';
    if (!record || !Number.isFinite(Date.parse(record.confirmedAt)) ||
        ![record.start,record.end].every(value => /^\d{4}-\d\d-\d\d$/.test(value))) continue;
    const version = /^\d+(\.\d+){1,3}$/.test(record.version) ? 'v' + record.version : 'versión desconocida';
    const extraction = Number.isFinite(Date.parse(record.extractedAt))
      ? 'Extracción ' + localTime(record.extractedAt) + ' ART'
      : 'Hora de extracción no registrada';
    target.textContent = label + ' · ' + extraction +
      ' · Confirmación ' + localTime(record.confirmedAt) + ' ART · ' + version +
      ' · Período ' + record.start + ' al ' + record.end;
  }
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.automaticHistory) showAutomaticHistory(changes.automaticHistory.newValue);
});
const credentialInput = document.getElementById('connector-credential');
const credentialStatus = document.getElementById('connector-status');
const removeCredential = document.getElementById('remove-connector-credential');

async function showCredentialStatus() {
  const {connectorCredential} = await chrome.storage.local.get('connectorCredential');
  const configured = connectorCredentialPattern.test(connectorCredential ?? '');
  credentialStatus.textContent = configured ? 'Autorización guardada en este Chrome.' : 'Falta autorizar este Chrome para la agenda.';
  removeCredential.hidden = !configured;
}
void showCredentialStatus();

async function saveConnectorCredential(value) {
  const credential = value.trim();
  if (!connectorCredentialPattern.test(credential)) {
    credentialStatus.textContent = 'La autorización no tiene el formato esperado.';
    return;
  }
  try {
    await chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
    const checked = await foxConnectorRequest(credential);
    if (!checked?.success) {
      credentialStatus.textContent = checked?.message || 'No se pudo autorizar este conector.';
      return;
    }
    await chrome.storage.local.set({connectorCredential:credential});
    await showCredentialStatus();
  } catch {
    credentialStatus.textContent = 'No se pudo verificar la autorización con NAVE.Plan.';
  }
}
document.getElementById('save-connector-credential').addEventListener('click', async () => {
  const credential = credentialInput.value;
  credentialInput.value = '';
  await saveConnectorCredential(credential);
});
const credentialFile = document.getElementById('connector-credential-file');
credentialFile.addEventListener('change', async () => {
  const file = credentialFile.files?.[0];
  credentialFile.value = '';
  if (!file) return;
  if (file.size > 128) {
    credentialStatus.textContent = 'El archivo de autorización no es válido.';
    return;
  }
  try {
    await saveConnectorCredential(await file.text());
  } catch {
    credentialStatus.textContent = 'No se pudo leer el archivo de autorización.';
  }
});
removeCredential.addEventListener('click', async () => {
  await chrome.storage.local.remove('connectorCredential');
  await showCredentialStatus();
});
