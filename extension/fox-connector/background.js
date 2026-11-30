importScripts('period.js', 'secure-channel.js', 'sync-core.js');

const alarmName = 'navefox-daily';
// Keep scheduled runs disabled until the full connector is validated.
const automationValidated = true;
// A separate authorization is required before a production import is sent.
const productionImportAuthorized = false;
const dayKey = date => argentinaDay(date);
async function schedule() {
  const {time,auto,pendingScheduledDay,lastScheduledSuccess} = await chrome.storage.local.get(['time','auto','pendingScheduledDay','lastScheduledSuccess']);
  if (!automationValidated || auto !== true || !/^\d{2}:\d{2}$/.test(time || '')) { await chrome.alarms.clear(alarmName); return; }
  const [hours,minutes] = time.split(':').map(Number);
  if (hours > 23 || minutes > 59) return;
  const next = pendingScheduledDay && pendingScheduledDay !== lastScheduledSuccess ? Date.now() + 15 * 60 * 1000 : nextArgentinaTime(new Date(),time);
  await chrome.storage.local.set({nextScheduledAt:next});
  await chrome.alarms.create(alarmName,{when:next});
}
async function runScheduled() {
  const today = dayKey(new Date());
  const {lastScheduledSuccess,auto,pendingScheduledDay,pendingImport,lastNotice} = await chrome.storage.local.get(['lastScheduledSuccess','auto','pendingScheduledDay','pendingImport','lastNotice']);
  if (!automationValidated || auto !== true || lastScheduledSuccess === today) return;
  const dueDay = pendingScheduledDay || today;
  await chrome.storage.local.set({pendingScheduledDay:dueDay});
  const result = pendingImport ? await resolvePendingImport() : await syncFoxNow('scheduled',dueDay);
  if (!result.success) {
    const notice = `${dueDay}:${result.message}`;
    if (lastNotice !== notice) {
      await chrome.notifications.create({type:'basic',iconUrl:'icon.png',title:'NAVE.Plan Fox',message:result.message || 'No se pudo sincronizar Fox.'});
      await chrome.storage.local.set({lastNotice:notice});
    }
  }
}
async function recover() {
  const {time,auto,lastScheduledSuccess,pendingScheduledDay,nextScheduledAt} = await chrome.storage.local.get(['time','auto','lastScheduledSuccess','pendingScheduledDay','nextScheduledAt']);
  if (automationValidated && auto === true && /^\d{2}:\d{2}$/.test(time || '')) {
    const [hours,minutes] = time.split(':').map(Number);
    const now = new Date();
    if (hours < 24 && minutes < 60 && (pendingScheduledDay || (Number.isFinite(nextScheduledAt) && nextScheduledAt <= now.getTime())) && lastScheduledSuccess !== dayKey(now)) {
      if (Number.isFinite(nextScheduledAt) && nextScheduledAt < now.getTime() - 60000 && !pendingScheduledDay) {
        await chrome.notifications.create({type:'basic',iconUrl:'icon.png',title:'NAVE.Plan Fox',message:'Se recuperó una sincronización pendiente mientras Chrome estuvo cerrado.'});
      }
      await runScheduled();
    }
  }
  await schedule();
}
async function initializeSchedule() {
  const {dailyActivationV1} = await chrome.storage.local.get(['dailyActivationV1']);
  if (!dailyActivationV1) await chrome.storage.local.set({dailyActivationV1:true,auto:true,time:'08:00',periodMode:'current-month',nextScheduledAt:nextArgentinaTime(new Date(),'08:00')});
  await recover();
}
chrome.runtime.onInstalled.addListener(() => { void initializeSchedule(); });
chrome.runtime.onStartup.addListener(() => { void recover(); });
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === alarmName) void runScheduled().finally(schedule); });
chrome.runtime.onMessage.addListener((message,_sender,respond) => {
  if (message?.type === 'navefox:check-nave') { respond({ready:hasNaveConnection()}); return; }
  if (message?.type === 'navefox:sync-now') {
    if (!productionImportAuthorized) { respond({success:false,message:'Envío productivo desactivado: falta autorización y validación completa.'}); return; }
    syncFoxNow().then(respond); return true;
  }
  if (message?.type === 'navefox:reschedule') { schedule().then(() => respond({ok:true})); return true; }
  if (message?.type === 'navefox:verify-pending') { resolvePendingImport().then(respond); return true; }
});
