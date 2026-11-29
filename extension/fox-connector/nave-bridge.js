// Only this extension can invoke its content-script message listener.
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'navefox:deliver-report') {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => finish({success:false, message:'No se confirmó la importación. Verificá el último corte antes de reintentar.'}), 120000);
    let done = false;
    function finish(result) { if (done) return; done = true; clearTimeout(timer); window.removeEventListener('message', onResult); sendResponse(result); }
    function onResult(event) {
      if (event.source === window && event.origin === location.origin && event.data?.type === 'navefox:import-result' && event.data.id === id) {
        finish({success:event.data.success === true, stored:event.data.stored, runId:event.data.runId, repeated:event.data.repeated, message:event.data.message});
      }
    }
    window.addEventListener('message', onResult);
    window.postMessage({type:'navefox:import-report', id, base64:message.base64, periodStart:message.periodStart, periodEnd:message.periodEnd, extractedAt:message.extractedAt}, location.origin);
    return true;
  }
  if (message?.type === 'navefox:probe') {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => finish(false), 2000);
    let done = false;
    function finish(ready) { if (done) return; done = true; clearTimeout(timer); window.removeEventListener('message', onResult); sendResponse({ready}); }
    function onResult(event) { if (event.source === window && event.origin === location.origin && event.data?.type === 'navefox:import-result' && event.data.id === id && event.data.ready === true) finish(true); }
    window.addEventListener('message', onResult);
    window.postMessage({type:'navefox:probe-app', id}, location.origin);
    return true;
  }
});
