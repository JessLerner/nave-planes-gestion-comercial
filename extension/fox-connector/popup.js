const time = document.getElementById('time');
const start = document.getElementById('start');
const end = document.getElementById('end');
const status = document.getElementById('status');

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
