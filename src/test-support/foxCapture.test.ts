import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync('extension/fox-connector/fox-capture.js', 'utf8');
function setup(content: string, responseUrl = 'https://foxcrm.net/app/reporte_cartera_leads.php') {
  const fields = new FormData(); fields.set('accion', 'otra'); fields.set('fecha_desde', '2026-11-01');
  let requested = '';
  class Form { constructor() { return fields; } }
  const context = { URL, URLSearchParams, TextDecoder, Uint8Array, FormData:Form, location:{origin:'https://foxcrm.net'}, document:{querySelectorAll:() => [{}]}, btoa:(s:string) => Buffer.from(s,'binary').toString('base64'), fetch:async (url:URL) => { requested = url.toString(); return { ok:true, url:responseUrl, arrayBuffer:async () => new TextEncoder().encode(content).buffer }; } };
  const capture = runInNewContext(`${source}; captureFoxExport`, context) as () => Promise<{base64:string;size:number}>;
  return { capture, requested:() => requested };
}
test('captura exportación Fox en memoria y aplica acción de exportar', async () => {
  const instance = setup('<table><tr><th>ID</th></tr><tr><td>synthetic</td></tr></table>');
  const result = await instance.capture();
  assert.ok(result.size > 0);
  assert.match(instance.requested(), /accion=exportarListadoXLS/);
  assert.match(Buffer.from(result.base64,'base64').toString(), /synthetic/);
});
test('captura rechaza una respuesta que no es reporte', async () => {
  await assert.rejects(setup('<html>login</html>').capture(), /archivo de reporte válido/);
  await assert.rejects(setup('<table><tr><th>ID</th></tr></table>', 'https://foxcrm.net/login.php').capture(), /verificá la sesión/);
});
