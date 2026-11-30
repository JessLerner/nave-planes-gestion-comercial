importScripts('secure-channel.js', 'sync-core.js');

const alarmName = 'navefox-daily';
// Keep scheduled runs disabled until the full connector is validated.
const automationValidated = false;
// A separate authorization is required before a production import is sent.
const productionImportAuthorized = false;
const dayKey = date => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
async function schedule() {
  const {time,auto} = await chrome.storage.local.get(['time','auto']);
  if (!automationValidated || auto !== true || !/^\d{2}:\d{2}$/.test(time || '')) { await chrome.alarms.clear(alarmName); return; }
  const [hours,minutes] = time.split(':').map(Number);
  if (hours > 23 || minutes > 59) return;
  const next = new Date(); next.setHours(hours,minutes,0,0);
  if (next.getTime() <= Date.now()) next.setDate(next.getDate()+1);
  await chrome.alarms.create(alarmName,{when:next.getTime()});
}
async function runScheduled() {
  const today = dayKey(new Date());
  const {lastScheduledAttempt,auto} = await chrome.storage.local.get(['lastScheduledAttempt','auto']);
  if (!automationValidated || auto !== true || lastScheduledAttempt === today) return;
  await chrome.storage.local.set({lastScheduledAttempt:today});
  const result = await syncFoxNow();
  if (!result.success) await chrome.notifications.create({type:'basic',iconUrl:'icon.png',title:'NAVE.Plan Fox',message:result.message || 'No se pudo sincronizar Fox.'});
}
async function recover() {
  const {time,auto,lastScheduledAttempt} = await chrome.storage.local.get(['time','auto','lastScheduledAttempt']);
  if (automationValidated && auto === true && /^\d{2}:\d{2}$/.test(time || '')) {
    const [hours,minutes] = time.split(':').map(Number);
    const now = new Date(); const due = new Date(now); due.setHours(hours,minutes,0,0);
    if (hours < 24 && minutes < 60 && now >= due && lastScheduledAttempt !== dayKey(now)) await runScheduled();
  }
  await schedule();
}
chrome.runtime.onInstalled.addListener(() => { void schedule(); });
chrome.runtime.onStartup.addListener(() => { void recover(); });
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === alarmName) void runScheduled().finally(schedule); });
chrome.runtime.onMessage.addListener((message,_sender,respond) => {
  if (message?.type === 'navefox:check-nave') { respond({ready:hasNaveConnection()}); return; }
  if (message?.type === 'navefox:sync-now') {
    if (!productionImportAuthorized) { respond({success:false,message:'Envío productivo desactivado: falta autorización y validación completa.'}); return; }
    syncFoxNow().then(respond); return true;
  }
  if (message?.type === 'navefox:reschedule') { schedule().then(() => respond({ok:true})); return true; }
  if (message?.type === 'navefox:clear-verified-pending') { chrome.storage.local.remove('pendingImport').then(() => respond({ok:true})); return true; }
});
