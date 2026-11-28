// This probe reads only the report controls; it never reads or sends lead data.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'inspect-fox-report') return;
  const start = document.querySelector('input[name="fecha_desde"]');
  const end = document.querySelector('input[name="fecha_hasta"]');
  const list = document.querySelector('#listado');
  const refresh = list?.querySelector('button[onclick^="getListado"]');
  const exportXls = list?.querySelector('button[onclick^="exportarListadoXLS"]');
  sendResponse({ ready: Boolean(start && end && refresh && exportXls) });
});
