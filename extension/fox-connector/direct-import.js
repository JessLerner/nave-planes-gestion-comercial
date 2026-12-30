const connectorEndpoint = 'https://gestioncomercial.naveplan.workers.dev/api/fox-connector';
const connectorCredentialPattern = /^[a-z0-9_-]{3,48}\.[A-Za-z0-9_-]{43}$/;

async function foxConnectorRequest(credential, { receipt, legacyReceipt, report } = {}) {
  if (!connectorCredentialPattern.test(credential ?? '')) {
    return {success:false,rejected:true,message:'Configurá la autorización del conector para la agenda.'};
  }
  const url = new URL(connectorEndpoint);
  if (receipt) {
    url.searchParams.set('attemptId', receipt.attemptId);
    if (receipt.scheduledDay) url.searchParams.set('autoDay', receipt.scheduledDay);
    if (receipt.slot) url.searchParams.set('slot', receipt.slot);
  }
  if (legacyReceipt) {
    url.searchParams.set('legacyExtractedAt', legacyReceipt.extractedAt);
    url.searchParams.set('periodStart', legacyReceipt.periodStart);
    url.searchParams.set('periodEnd', legacyReceipt.periodEnd);
    if (legacyReceipt.mode === 'scheduled') url.searchParams.set('autoDay', legacyReceipt.scheduledDay);
  }
  const response = await fetch(url, {
    method: report ? 'POST' : 'GET',
    headers: {Authorization:'FoxConnector ' + credential, ...(report ? {'Content-Type':'application/json'} : {})},
    ...(report ? {body:JSON.stringify(report)} : {}),
    cache:'no-store',
    credentials:'omit',
    redirect:'error',
  });
  let result;
  try {
    result = await response.json();
  } catch {
    return {success:false,message:'NAVE.Plan devolvió una respuesta inválida (HTTP ' + response.status + ').'};
  }
  return {...result,rejected:result.success === false && [400,401,403,409].includes(response.status)};
}
