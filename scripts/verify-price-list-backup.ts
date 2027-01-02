import { createHash } from 'node:crypto';
import { runPriceListUpdate } from '../api/price-list-manual-update';
import { authenticatedPriceAppsScript } from '../api/price-sheet-backup-transport';
import { parsePriceSheet, sheetBrands } from '../src/services/prices/monthlyPriceSheet';

async function assertUnsignedRejected(url: string) {
  const signal = AbortSignal.timeout(15000);
  let response = await fetch(url,{
    method:'POST',redirect:'manual',signal,headers:{'content-type':'application/json'},body:'{}',
  });
  if (response.status === 302 || response.status === 303) {
    const location = new URL(response.headers.get('location') ?? url);
    if (location.origin !== 'https://script.googleusercontent.com' || location.pathname !== '/macros/echo') throw new Error();
    response = await fetch(location,{redirect:'error',signal});
  }
  const result = await response.json();
  if (!response.ok || result?.ok !== false || Object.keys(result).length !== 1) throw new Error();
}

async function run() {
  const jobId = process.env.LISTAS_VERIFY_JOB_ID ?? '';
  const reader = authenticatedPriceAppsScript({
    url:process.env.LISTAS_MANUAL_WEB_APP_URL ?? '',
    signingKey:process.env.LISTAS_READER_HMAC ?? '',purpose:'reader',
  });
  const writer = authenticatedPriceAppsScript({
    url:process.env.LISTAS_BACKUP_WEB_APP_URL ?? '',
    signingKey:process.env.LISTAS_BACKUP_HMAC ?? '',purpose:'backup',
  });
  if (process.env.LISTAS_READER_HMAC === process.env.LISTAS_BACKUP_HMAC) throw new Error();
  await Promise.all([
    assertUnsignedRejected(process.env.LISTAS_MANUAL_WEB_APP_URL!),
    assertUnsignedRejected(process.env.LISTAS_BACKUP_WEB_APP_URL!),
  ]);
  const verify = () => runPriceListUpdate(jobId,{kind:'verify'},{
    async dispatchReader(id) {
      const result = await reader({action:'verify_listas_read',jobId:id}) as {
        jobId:string; sheetTitle:string;
        tabs:Array<{title:string;brandKey?:string;hidden?:boolean;values?:Parameters<typeof parsePriceSheet>[0]}>;
      };
      if (result?.jobId !== id || typeof result.sheetTitle !== 'string' ||
          !result.sheetTitle.trim() || !Array.isArray(result.tabs)) throw new Error();
      const keys = result.tabs.map(tab => tab.brandKey ?? tab.title);
      if (new Set(keys).size !== keys.length || keys.length !== Object.keys(sheetBrands).length ||
          keys.some(key => !Object.hasOwn(sheetBrands,key))) throw new Error();
      const tabs = result.tabs.filter(tab=>!tab.hidden).map(tab => ({
        title:tab.title,brand:sheetBrands[tab.brandKey ?? tab.title],source:parsePriceSheet(tab.values ?? []),
      })).sort((a,b)=>a.brand.localeCompare(b.brand));
      const periods = new Set(tabs.map(tab=>tab.source.effectiveDate.slice(0,7)));
      if (periods.size !== 1) throw new Error();
      const period = tabs[0].source.effectiveDate.slice(0,7);
      const content = Buffer.from(JSON.stringify({sheetTitle:result.sheetTitle,tabs}));
      const snapshotHash = createHash('sha256').update(content).digest('hex');
      return {jobId:id,versions:[{versionId:id,period,snapshotHash,content}]};
    },
    invokeWriter:writer,
  });
  const result = await verify();
  const replay = await verify();
  if (result.state !== 'verified' || JSON.stringify(replay) !== JSON.stringify(result)) throw new Error();
  // Evidence contains only correlation and digests, never prices or URLs.
  console.log(JSON.stringify({jobId:result.jobId,state:result.state,unsignedRejected:true,replayMatched:true,
    hashes:result.backups.map(({digest})=>digest)}));
}

run().catch(() => {
  console.error('Verificación de Listas interrumpida. No se modificó la versión vigente.');
  process.exitCode = 1;
});
