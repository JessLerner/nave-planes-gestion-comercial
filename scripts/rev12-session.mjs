import { buildSync } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'rev12-session-'));
const file = join(dir, 'test.html');
const js = buildSync({
  entryPoints:['scripts/rev12-session.jsx'], bundle:true, write:false,
  define:{'process.env.NODE_ENV':'"production"'}
}).outputFiles[0].text;
writeFileSync(file, `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'">
<main></main><output>pending</output><script>${js.replace(/<\/script/gi,'<\\/script')}</script>`);
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const html = execFileSync(chrome, ['--headless','--disable-background-networking','--disable-sync',
  '--no-first-run','--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=5000',
  '--dump-dom',pathToFileURL(file).href], {
  encoding:'utf8',maxBuffer:8*1024*1024,timeout:30000,stdio:['ignore','pipe','ignore']
});
const status = html.match(/<output>([^<]*)<\/output>/)?.[1];
if (status !== 'PASS') throw Error(status || 'Missing browser result');
console.log('PASS: late role, account, refresh and expired Scoring responses');
