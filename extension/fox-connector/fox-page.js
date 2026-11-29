// Report bytes are handled only for an explicitly requested capture.
let exporting = false;
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const start = document.querySelector('input[name="fecha_desde"]');
  const end = document.querySelector('input[name="fecha_hasta"]');
  const list = document.querySelector('#listado');
  const refresh = list?.querySelector('button[onclick^="getListado"]');
  const exportXls = list?.querySelector('button[onclick^="exportarListadoXLS"]');
  if (message?.type === 'inspect-fox-report') {
    sendResponse({ ready: Boolean(start && end && list && refresh && exportXls), missing: [!start && 'fecha inicial', !end && 'fecha final', !list && 'listado', !refresh && 'actualización', !exportXls && 'exportación'].filter(Boolean) });
    return;
  }
  if (message?.type !== 'export-current-report' && message?.type !== 'capture-current-report') return;
  if (exporting) { sendResponse({ message: 'Ya hay una exportación en curso.' }); return; }
  const toFoxDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}` : '';
  if (!start || !end || !list || !refresh || !exportXls || !toFoxDate(message.start) || !toFoxDate(message.end)) {
    sendResponse({ message: 'No se encontró el reporte o el período no es válido.' });
    return;
  }
  const hasVisibleRows = () => [...list.querySelectorAll('tbody tr')].some(row => row.getClientRects().length > 0);
  exporting = true;
  let settled = false, timer, deadline, observer;
  const finish = (messageText, result = {}) => { if (settled) return; settled = true; exporting = false; clearTimeout(timer); clearTimeout(deadline); observer?.disconnect(); sendResponse({ message: messageText, ...result }); };
  const runExport = () => {
    if (hasVisibleRows()) { finish('Recargá el reporte de Fox antes de exportar para evitar usar un listado anterior.'); return; }
    observer = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (hasVisibleRows() && !list.innerText.includes('Todavía no cargaste el listado')) {
          observer.disconnect();
          if (message.type === 'capture-current-report') {
            captureFoxExport().then(report => finish('Reporte capturado; todavía no se importó en NAVE.Plan.', { report, extractedAt:new Date().toISOString() })).catch(error => {
              const known = ['Fox no expuso los parámetros de exportación.', 'Fox no devolvió el reporte; verificá la sesión.', 'El archivo Fox está vacío o supera el tamaño permitido.', 'Fox no devolvió un archivo de reporte válido.'];
              finish(known.includes(error?.message) ? error.message : 'Falló la comunicación con Fox durante la captura.');
            });
          } else {
            exportXls.click();
            finish('Exportación solicitada a Fox. Confirmá la descarga; todavía no se importó en NAVE.Plan.');
          }
        }
      }, 1200);
    });
    observer.observe(list, { childList: true, subtree: true, attributes: true });
    deadline = setTimeout(() => finish('Fox no confirmó la carga del listado. No se solicitó la exportación.'), 60000);
    refresh.click();
  };
  if (start.value !== toFoxDate(message.start) || end.value !== toFoxDate(message.end)) {
    const requestId = crypto.randomUUID();
    const onResult = event => {
      if (event.detail?.requestId !== requestId) return;
      document.removeEventListener('navefox:period-result', onResult);
      clearTimeout(deadline);
      if (!event.detail.ok || start.value !== toFoxDate(message.start) || end.value !== toFoxDate(message.end)) {
        finish('Fox no aceptó el período automáticamente. Seleccionalo en Fox y volvé a intentar.');
        return;
      }
      runExport();
    };
    document.addEventListener('navefox:period-result', onResult);
    deadline = setTimeout(() => { document.removeEventListener('navefox:period-result', onResult); finish('No se pudo configurar el período en Fox.'); }, 3000);
    document.dispatchEvent(new CustomEvent('navefox:set-period', { detail: { start: message.start, end: message.end, requestId } }));
  } else runExport();
  return true;
});
