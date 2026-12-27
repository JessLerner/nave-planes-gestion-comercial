import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';

const version = 'rev17/v1';
const names = ['administrative.json', 'sales-minute.pdf', 'cash.json', 'cash-sheet.pdf'];
const [directory, hashFile, mode] = process.argv.slice(2);
if (!directory || !hashFile || !['--check', '--apply'].includes(mode)) {
  throw new Error('Uso: node scripts/load-presentation-templates.mjs <directorio privado> <huellas aprobadas.json> --check|--apply');
}

const expected = JSON.parse(await readFile(hashFile, 'utf8'));
if (!expected || Object.keys(expected).length !== names.length ||
    !names.every(name => typeof expected[name] === 'string' && /^[a-f0-9]{64}$/.test(expected[name]))) {
  throw new Error('Se requieren las cuatro huellas aprobadas.');
}
const objects = await Promise.all(names.map(async name => {
  const bytes = await readFile(join(directory, name));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== expected[name] || !bytes.length || bytes.length > 8388608) {
    throw new Error('Tamaño o huella inválida: ' + name);
  }
  if (name.endsWith('.json')) {
    const manifest = JSON.parse(bytes.toString('utf8'));
    if (mode === '--apply' && manifest.approvedForGeneration !== true) throw new Error('Manifiesto sin aprobación: ' + name);
  } else if (bytes.subarray(0, 5).toString() !== '%PDF-') {
    throw new Error('Archivo PDF inválido: ' + name);
  }
  return { name, bytes, sha256 };
}));
if (mode === '--check') {
  console.log('Cuatro archivos y huellas verificados localmente.');
} else {
  const connectionString = process.env.NAVE_PRESENTATION_TEMPLATE_LOAD_DATABASE_URL;
  if (!connectionString) throw new Error('Falta la conexión privada del operador autorizado.');
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query('begin');
    await client.query('lock table presentation_private.templates in share row exclusive mode');
    for (const object of objects) {
      await client.query(
        `insert into presentation_private.templates(version,object_name,content,sha256)
         values ($1,$2,$3,$4) on conflict (version,object_name) do nothing`,
        [version, object.name, object.bytes, object.sha256],
      );
    }
    const { rows } = await client.query('select object_name,sha256 from presentation_private.templates where version=$1', [version]);
    if (rows.length !== names.length || rows.some(row => expected[row.object_name] !== row.sha256)) {
      throw new Error('La versión contiene objetos de otra revisión; no se reemplazó ningún archivo.');
    }
    await client.query('commit');
    console.log('Cuatro objetos de la misma versión verificados y cargados.');
  } catch (error) {
    await client.query('rollback');
    if (error instanceof Error && error.message.startsWith('La versión')) throw error;
    throw new Error('No se pudo completar la carga privada de plantillas.');
  } finally {
    await client.end();
  }
}
