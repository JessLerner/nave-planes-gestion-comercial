// The export request remains on Fox and uses the active browser session.
// Report bytes are kept in memory only and are never logged or persisted here.
async function captureFoxExport() {
  const params = new URLSearchParams();
  for (const form of document.querySelectorAll('form')) {
    for (const [name, value] of new FormData(form)) {
      if (typeof value === 'string') params.append(name, value);
    }
  }
  if (!params.has('accion')) throw new Error('Fox no expuso los parámetros de exportación.');
  params.set('accion', 'exportarListadoXLS');
  const url = new URL('/app/reporte_cartera_leads.php', location.origin);
  url.search = params.toString();
  const response = await fetch(url, { credentials:'same-origin', redirect:'follow', cache:'no-store' });
  if (!response.ok || new URL(response.url).origin !== location.origin || new URL(response.url).pathname !== url.pathname) throw new Error('Fox no devolvió el reporte; verificá la sesión.');
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('El archivo Fox está vacío o supera el tamaño permitido.');
  const header = new TextDecoder().decode(bytes.subarray(0, 8192)).toLowerCase();
  const htmlTable = /<table\b/.test(header) && /<t[dh]\b[^>]*>\s*id\s*<\/t[dh]>/.test(header);
  const excelBinary = bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
  const excelZip = bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (!htmlTable && !excelBinary && !excelZip) throw new Error('Fox no devolvió un archivo de reporte válido.');
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  return { base64:btoa(binary), size:bytes.length };
}
