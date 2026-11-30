import * as XLSX from 'xlsx';
import type { BatchRow } from '../../../api/lib/roster-batch-plan';
import type { SheetRow } from '../../../api/lib/roster-preview';

export type Decision = 'listo' | 'freelance' | 'excluido' | 'revisar';
export type ImportRow = SheetRow & { decision: Decision; note: string };

const sheetName = 'ESTRUCTURA RRHH ACTIVA OK';
const required = ['NOMBRE DEL RECURSO', 'NUMERO DE DNI'] as const;
const text = (value: unknown) => String(value ?? '').trim();

export function parseRosterWorkbook(contents: ArrayBuffer, batch = false) {
  const workbook = XLSX.read(contents, { type: 'array' });
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) throw new Error('No se encontró la pestaña ESTRUCTURA RRHH ACTIVA OK.');

  const source = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });
  if (!source.length || required.some(column => !Object.hasOwn(source[0], column))) {
    throw new Error('Faltan filas o encabezados de nombre y DNI.');
  }

  if (batch) {
    const columns = ['NOMBRE DEL RECURSO', 'NUMERO DE DNI', 'LEGAJO', 'NOMINA', 'CATEGORIA',
      'SUPERVISOR - RESPONSABLE', 'GERENTE A CARGO', 'ESTADO'];
    if (columns.some(column => !Object.hasOwn(source[0], column))) {
      throw new Error('Faltan columnas requeridas para actualizar la nómina.');
    }
    const header = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1 })[0];
    const invalidCells = columns.flatMap(column => {
      const c = header.indexOf(column);
      return source.map(row => XLSX.utils.encode_cell({r: Number(row.__rowNum__), c})).filter(address => {
        const cell = sheet[address];
        return cell?.t === 'e' || (cell?.f && cell.v === undefined);
      });
    });
    const documentColumn = header.indexOf('NUMERO DE DNI');
    const impreciseDocuments = source.flatMap(row => {
      const value = row['NUMERO DE DNI'];
      return typeof value === 'number' && (!Number.isSafeInteger(value) || Math.abs(value) >= 1e15)
        ? [XLSX.utils.encode_cell({ r: Number(row.__rowNum__), c: documentColumn })] : [];
    });
    if (impreciseDocuments.length) {
      throw new Error('La identificación en ' + impreciseDocuments.join(', ') +
        ' no puede leerse con precisión como número de Excel. Usá el valor original en formato texto.');
    }
    if (invalidCells.length) {
      throw new Error('Celdas sin un valor legible: ' + invalidCells.join(', ') + '. Exportá el archivo como valores.');
    }
  }
  const reviewRows: BatchRow[] = [];
  const initialRows: ImportRow[] = [];
  for (const [index, row] of source.entries()) {
    const legajoValue = text(row.LEGAJO);
    const coaching = legajoValue.toUpperCase() === 'COACHING' || text(row.NOMINA).toUpperCase() === 'COACHING';
    const resource: BatchRow = {
      line: Number(row.__rowNum__) + 1 || index + 2,
      status: text(row.ESTADO), coaching,
      name: text(row['NOMBRE DEL RECURSO']).toUpperCase(),
      dni: text(row['NUMERO DE DNI']),
      legajo: legajoValue.toUpperCase() === 'COACHING' ? '' : legajoValue,
      nomina: text(row.NOMINA).toUpperCase(),
      category: text(row.CATEGORIA).toUpperCase(),
      supervisor: text(row['SUPERVISOR - RESPONSABLE']).toUpperCase(),
      manager: text(row['GERENTE A CARGO']).toUpperCase(),
    };
    if (!Object.entries(resource).some(([key, value]) => key !== 'line' && key !== 'coaching' && value !== '')) continue;
    reviewRows.push(resource);

    if (resource.nomina === 'CONVENCIONAL') {
      initialRows.push({ ...resource, decision: 'excluido', note: 'Nómina Convencional: no se importa.' });
      continue;
    }
    const freelance = /FREE\s*LANCE/.test(resource.nomina);
    const alerts = [];
    if (!/^\d{7,8}$/.test(resource.dni.replace(/[.\s]/g, ''))) alerts.push('DNI obligatorio (7 a 8 dígitos)');
    if (!resource.legajo && !coaching && !resource.category.includes('COACHING') && !freelance) alerts.push('Falta legajo');
    if (!resource.category) alerts.push('Falta cargo/categoría');
    if (!resource.manager && resource.category.includes('SUPERVISOR') && !freelance) alerts.push('Falta responsable superior');
    initialRows.push({
      ...resource,
      decision: alerts.length ? 'revisar' : freelance ? 'freelance' : 'listo',
      note: alerts.join(' · ') || 'Datos listos para revisar.',
    });
  }
  if (!reviewRows.length) throw new Error('La pestaña activa está vacía.');
  return { initialRows, reviewRows };
}
