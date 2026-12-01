import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { parseFoxLeadReport } from './parseFoxLeadReport';

test('Fox parser keeps one current row per lead ID before upload', async () => {
  const sheet = XLSX.utils.json_to_sheet([
    { ID: 'FOX-1', Estado: 'Sin Gestión', 'Usuario Gestion': 'Ana Pérez' },
    { ID: 'FOX-1', Estado: 'Cerrado', 'Usuario Gestion': 'Ana Pérez', Vendido: 'Sí' },
    { ID: 'FOX-2', Estado: 'En gestión', 'Usuario Gestion': 'Bruno Díaz' },
  ]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, 'Cartera');
  const file = new File([XLSX.write(book, { type: 'array', bookType: 'xlsx' })], 'cartera.xlsx');

  const result = await parseFoxLeadReport(file);

  assert.equal(result.totalRows, 3);
  assert.equal(result.duplicateIds, 1);
  assert.equal(result.rows.length, 2);
  assert.deepEqual(result.rows.find(row => row.leadId === 'FOX-1')?.status, 'Cerrado');
  assert.equal(result.rows.find(row => row.leadId === 'FOX-1')?.sold, true);
});
