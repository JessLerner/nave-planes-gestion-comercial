// Chrome authenticates the external port's sender; no window.postMessage relay.
const navePorts = new Map();
const naveRequests = new Map();
chrome.runtime.onConnectExternal.addListener(port => {
  const sender = port.sender;
  let origin;
  try { origin = new URL(sender?.url || '').origin; } catch { port.disconnect(); return; }
  if (port.name !== 'navefox-v1' || origin !== 'https://gestioncomercial.naveplan.workers.dev' || sender?.frameId !== 0 || !Number.isInteger(sender?.tab?.id)) { port.disconnect(); return; }
  const tabId = sender.tab.id;
  navePorts.set(tabId, port);
  port.onMessage.addListener(message => {
    const request = naveRequests.get(message?.id);
    if (!request || request.port !== port || message.type !== 'navefox:import-result') return;
    naveRequests.delete(message.id);
    clearTimeout(request.timer);
    request.resolve(message);
  });
  port.onDisconnect.addListener(() => {
    if (navePorts.get(tabId) === port) navePorts.delete(tabId);
    for (const [id, request] of naveRequests) if (request.port === port) {
      naveRequests.delete(id); clearTimeout(request.timer); request.resolve(null);
    }
  });
});
function hasNaveConnection() { return navePorts.size > 0; }
function sendNaveReport(report) {
  const port = navePorts.values().next().value;
  if (!port) return Promise.resolve(null);
  const id = crypto.randomUUID();
  return new Promise(resolve => {
    const timer = setTimeout(() => { naveRequests.delete(id); resolve(null); }, 120000);
    naveRequests.set(id, {port,resolve,timer});
    try { port.postMessage({type:'navefox:import-report',id,...report}); }
    catch { clearTimeout(timer); naveRequests.delete(id); resolve(null); }
  });
}
