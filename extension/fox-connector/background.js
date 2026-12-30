importScripts('period.js', 'secure-channel.js', 'direct-import.js', 'report-parser.js', 'sync-core.js');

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
function workSlot(now) {
  const {hour,minute} = argentinaParts(now);
  if (hour < 9 || hour > 20 || (hour === 20 && minute >= 30)) return null;
  return String(hour).padStart(2,'0') + (minute < 30 ? ':00' : ':30');
}
async function schedule() {
  const settings = await chrome.storage.local.get(preferenceKeys);
  if (!automaticEnabled(settings)) {
    await chrome.alarms.clear(alarmName);
    return;
  }
  const now = new Date();
  const {year,month,day,hour,minute} = argentinaParts(now);
  const next = hour < 9 || hour >= 20 ? nextArgentinaTime(now,'09:00')
    : argentinaTimeOnDay(year,month,day,hour+(minute >= 30 ? 1 : 0),minute < 30 ? 30 : 0);
  await chrome.alarms.create(alarmName,{when:next});
  await chrome.storage.local.set({nextScheduledAt:next});
}
async function runScheduled() {
  const now = new Date();
  const today = dayKey(now);
  const slot = workSlot(now);
  if (!slot) return;
  const key = today+'T'+slot;
  const settings = await chrome.storage.local.get([...preferenceKeys,'lastAttemptedSlot','lastNotice']);
  const {lastNotice} = settings;
  if (!automaticEnabled(settings) || settings.lastAttemptedSlot === key) return;

  await chrome.storage.local.set({pendingScheduledDay:today,lastAttemptedSlot:key});
  let result;
  try {
    result = await syncFoxNow('scheduled',today,slot);
  } catch {
    result = {success:false,message:'Se interrumpió la sincronización. Revisá Fox y la autorización del conector.'};
  }
  await chrome.storage.local.set({dailyFailure:result.success ? null : {at:Date.now(),message:result.message || 'Sin confirmación'}});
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
    await runScheduled();
  } finally { await schedule(); }
}
// Only schedule settings travel through Chrome Sync. Never send sessions, reports or receipts.
async function useSharedAgenda(value) {
  if (!confirmedPreferences(value ?? {})) return false;
  const local = await chrome.storage.local.get(preferenceKeys);
  if (local.periodMode === 'custom') return false;
  await chrome.storage.local.set({time:value.time,auto:value.auto,periodMode:'current-month'});
  return true;
}
chrome.storage.onChanged?.addListener((changes,area) => {
  if (area === 'sync' && changes.foxDailyV1?.newValue) {
    void useSharedAgenda(changes.foxDailyV1.newValue).then(changed => changed && schedule());
  }
});
async function initializeSchedule() {
  await chrome.storage.local.setAccessLevel?.({accessLevel:'TRUSTED_CONTEXTS'});
  if (chrome.storage.sync) {
    const shared = await chrome.storage.sync.get('foxDailyV1').catch(()=>({}));
    await useSharedAgenda(shared.foxDailyV1);
  }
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
      respond({allowed: confirmedPreferences(state)});
    }, () => respond({allowed: false}));
    return true;
  }
  if (message?.type === 'navefox:check-nave') { checkNaveSession().then(result => respond({ready:result?.ready === true})); return true; }
  if (message?.type === 'navefox:sync-now') {
    chrome.storage.local.get([...preferenceKeys,'connectorCredential']).then(settings => confirmedPreferences(settings)
      ? syncFoxNow(settings.connectorCredential ? 'device-manual' : 'manual')
      : {success:false,message:'Confirmá la configuración del mes vigente antes de sincronizar.'}
    ).then(respond, () => respond({success:false,message:'No se pudo comprobar la configuración.'}));
    return true;
  }
  if (message?.type === 'navefox:reschedule') { schedule().then(() => respond({ok:true})); return true; }
});

chrome.runtime.onMessageExternal?.addListener((message,sender,respond) => {
  if (sender.origin !== 'https://gestioncomercial.naveplan.workers.dev' ||
      !['navefox:device-ready','navefox:device-sync','navefox:device-progress'].includes(message?.type)) return;
  (async () => {
    if (message.type === 'navefox:device-progress') return {progress:foxSyncProgress};
    if (message.type === 'navefox:device-sync') return syncFoxNow('device-manual');
    const {connectorCredential} = await chrome.storage.local.get('connectorCredential');
    return {ready:(await foxConnectorRequest(connectorCredential)).success === true};
  })().then(respond, () => respond({success:false,ready:false,message:'No se pudo contactar al conector Fox.'}));
  return true;
});
