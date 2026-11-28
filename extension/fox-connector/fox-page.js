// The connector never reads or sends customer records from the page.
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
  if (message?.type !== 'export-current-report') return;
  if (exporting) { sendResponse({ message: 'Ya hay una exportación en curso.' }); return; }
  const toFoxDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}` : '';
  // Do not change the date-picker behind Fox's back: its internal state must
  // agree with the visible values before asking Fox for a report.
  if (!start || !end || !list || !refresh || !exportXls || start.value !== toFoxDate(message.start) || end.value !== toFoxDate(message.end)) {
    sendResponse({ message: 'Seleccioná primero en Fox el mismo período indicado en la extensión.' });
    return;
  }
  const hasVisibleRows = () => [...list.querySelectorAll('tbody tr')].some(row => row.getClientRects().length > 0);
  if (hasVisibleRows()) {
    sendResponse({ message: 'Recargá el reporte de Fox antes de exportar para evitar usar un listado anterior.' });
    return;
  }
  exporting = true;
  let settled = false, timer;
  const finish = messageText => { if (settled) return; settled = true; exporting = false; clearTimeout(timer); observer.disconnect(); sendResponse({ message: messageText }); };
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (hasVisibleRows() && !list.innerText.includes('Todavía no cargaste el listado')) {
        exportXls.click();
        finish('Exportación solicitada a Fox. Confirmá la descarga; todavía no se importó en NAVE.Plan.');
      }
    }, 1200);
  });
  observer.observe(list, { childList: true, subtree: true, attributes: true });
  setTimeout(() => finish('Fox no confirmó la carga del listado. No se solicitó la exportación.'), 60000);
  refresh.click();
  return true;
});
