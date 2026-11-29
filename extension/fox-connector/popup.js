const time = document.getElementById('time');
const start = document.getElementById('start');
const end = document.getElementById('end');
const status = document.getElementById('status');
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

chrome.storage.local.get(['time', 'start', 'end']).then(settings => {
  if (settings.time) time.value = settings.time;
  if (settings.start) start.value = settings.start;
  if (settings.end) end.value = settings.end;
});
document.getElementById('save').addEventListener('click', async () => {
  if (!time.value || !start.value || !end.value || start.value > end.value) {
    status.textContent = 'Indicá una hora y un período válido.';
    return;
  }
  await chrome.storage.local.set({ time: time.value, start: start.value, end: end.value });
  status.textContent = 'Configuración guardada. La sincronización aún no está habilitada.';
});
document.getElementById('open').addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://foxcrm.net/app/reporte_cartera_leads.php' });
});
document.getElementById('check').addEventListener('click', async () => {
  const { tab, found, missing } = await findFoxReportTab();
  if (tab?.id == null) { status.textContent = missing?.length ? `No se detectaron controles: ${missing.join(', ')}.` : found ? 'Fox está abierto, pero la extensión no pudo conectarse. Recargá esa pestaña.' : 'No se encontró la pestaña del reporte Fox en este perfil de Chrome.'; return; }
  try {
    const result = await chrome.tabs.sendMessage(tab.id, { type: 'inspect-fox-report' });
    status.textContent = result?.ready ? 'Sesión y controles del reporte detectados. Sincronización aún no habilitada.' : 'No se detectaron los controles del reporte. Comprobá la sesión de Fox.';
  } catch {
    status.textContent = 'No se pudo inspeccionar Fox. Recargá la página del reporte y volvé a intentar.';
  }
});
document.getElementById('export').addEventListener('click', async () => {
  if (!start.value || !end.value || start.value > end.value) { status.textContent = 'Indicá un período válido.'; return; }
  const { tab, found, missing } = await findFoxReportTab();
  if (tab?.id == null) { status.textContent = missing?.length ? `No se detectaron controles: ${missing.join(', ')}.` : found ? 'Fox está abierto, pero la extensión no pudo conectarse. Recargá esa pestaña.' : 'No se encontró la pestaña del reporte Fox en este perfil de Chrome.'; return; }
  status.textContent = 'Actualizando el listado de Fox…';
  try {
    const result = await chrome.tabs.sendMessage(tab.id, { type: 'export-current-report', start: start.value, end: end.value });
    status.textContent = result?.message || 'No se pudo iniciar la exportación.';
  } catch { status.textContent = 'No se pudo acceder a Fox. Recargá el reporte y volvé a intentar.'; }
});

document.getElementById('capture').addEventListener('click', async () => {
  if (!start.value || !end.value || start.value > end.value) { status.textContent = 'Indicá un período válido.'; return; }
  const { tab } = await findFoxReportTab();
  if (tab?.id == null) { status.textContent = 'Abrí y recargá el reporte Fox con tu sesión iniciada.'; return; }
  status.textContent = 'Actualizando y capturando el reporte de Fox…';
  try {
    const result = await chrome.tabs.sendMessage(tab.id, { type:'capture-current-report', start:start.value, end:end.value });
    status.textContent = result?.report?.size ? `Captura verificada (${result.report.size} bytes). Todavía no se importó en NAVE.Plan.` : result?.message || 'No se pudo capturar el reporte.';
  } catch { status.textContent = 'No se pudo acceder a Fox. Recargá el reporte y volvé a intentar.'; }
});
