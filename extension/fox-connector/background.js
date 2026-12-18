importScripts('period.js', 'secure-channel.js', 'sync-core.js');

const alarmName = 'navefox-daily';
const dayKey = date => argentinaDay(date);
const preferenceKeys = ['auto','time','periodMode'];
function confirmedPreferences(settings) {
  return typeof settings.auto === 'boolean' && settings.periodMode === 'current-month'
    && typeof settings.time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(settings.time);
}
function automaticEnabled(settings) {
  return settings.auto === true && confirmedPreferences(settings);
}
async function schedule() {
  const settings = await chrome.storage.local.get([...preferenceKeys,'pendingScheduledDay','lastScheduledSuccess']);
  if (!automaticEnabled(settings)) {
    await chrome.alarms.clear(alarmName);
    return;
  }
  const {time,pendingScheduledDay,lastScheduledSuccess} = settings;
  const next = pendingScheduledDay && lastScheduledSuccess !== dayKey(new Date()) ? Date.now() + 15 * 60 * 1000 : nextArgentinaTime(new Date(),time);
  await chrome.storage.local.set({nextScheduledAt:next});
  await chrome.alarms.create(alarmName,{when:next,periodInMinutes:15});
}
async function runScheduled() {
  const today = dayKey(new Date());
  const settings = await chrome.storage.local.get([...preferenceKeys,'lastScheduledSuccess','pendingScheduledDay','pendingImport','lastNotice']);
  const {lastScheduledSuccess,pendingImport,lastNotice} = settings;
  if (!automaticEnabled(settings) || lastScheduledSuccess === today) return;

  await chrome.storage.local.set({pendingScheduledDay:today});
  const result = pendingImport ? await resolvePendingImport() : await syncFoxNow('scheduled',today);
  if (!result.success) {
    const notice = `${today}:${result.message}`;
    if (lastNotice !== notice) {
      await chrome.notifications.create({type:'basic',iconUrl:'icon.png',title:'NAVE.Plan Fox',message:result.message || 'No se pudo sincronizar Fox.'});
      await chrome.storage.local.set({lastNotice:notice});
    }
  }
}
let recovery;
function recover() {
  if (!recovery) recovery = recoverOnce().finally(() => { recovery = null; });
  return recovery;
}
async function recoverOnce() {
  try {
    const settings = await chrome.storage.local.get([...preferenceKeys,'lastScheduledSuccess','pendingScheduledDay','nextScheduledAt']);
    if (automaticEnabled(settings)) {
      const {lastScheduledSuccess,pendingScheduledDay,nextScheduledAt} = settings;
      const now = new Date();
      if ((pendingScheduledDay || (Number.isFinite(nextScheduledAt) && nextScheduledAt <= now.getTime())) && lastScheduledSuccess !== dayKey(now)) {
        if (Number.isFinite(nextScheduledAt) && nextScheduledAt < now.getTime() - 60000 && !pendingScheduledDay) {
          await chrome.notifications.create({type:'basic',iconUrl:'icon.png',title:'NAVE.Plan Fox',message:'Comprobando una sincronización pendiente.'}).catch(() => {});
        }
        await runScheduled();
      }
    }
  } finally { await schedule(); }
}
async function initializeSchedule() {
  const {dailyActivationV2} = await chrome.storage.local.get(['dailyActivationV2']);
  // Sólo evita la inicialización heredada al volver. No acredita consentimiento.
  if (dailyActivationV2 !== true) await chrome.storage.local.set({dailyActivationV2:true});
  await schedule();
}
chrome.runtime.onInstalled.addListener(() => { void initializeSchedule(); });
chrome.runtime.onStartup.addListener(() => { void recover(); });
chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === alarmName) void recover(); });
chrome.runtime.onMessage.addListener((message,_sender,respond) => {
  if (message?.type === 'navefox:manual-availability') {
    chrome.storage.local.get([...preferenceKeys,'pendingImport', 'lastScheduledSuccess']).then(state => {
      respond({allowed: confirmedPreferences(state) && !state.pendingImport && state.lastScheduledSuccess !== dayKey(new Date())});
    }, () => respond({allowed: false}));
    return true;
  }
  if (message?.type === 'navefox:check-nave') { checkNaveSession().then(result => respond({ready:result?.ready === true})); return true; }
  if (message?.type === 'navefox:sync-now') {
    chrome.storage.local.get(preferenceKeys).then(settings => confirmedPreferences(settings)
      ? syncFoxNow('manual',dayKey(new Date()))
      : {success:false,message:'Confirmá la configuración del mes vigente antes de sincronizar.'}
    ).then(respond, () => respond({success:false,message:'No se pudo comprobar la configuración.'}));
    return true;
  }
  if (message?.type === 'navefox:reschedule') { schedule().then(() => respond({ok:true})); return true; }
  if (message?.type === 'navefox:verify-pending') { resolvePendingImport().then(respond); return true; }
});
