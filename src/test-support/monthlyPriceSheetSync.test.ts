import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { publishPriceSheet } from '../../api/price-sheet-sync';

for (const mg of ['ausente','oculta','visible']) {
  test(`MG ${mg} queda fuera de la lectura, publicación y archivado`, async () => {
    const names = ['RENAULT','JEEP','PEUGEOT','CITROEN','FIAT','LEAPMOTOR','OFERTAS Y PROMOCIONES'];
    const spreadsheetReads: string[] = [];
    const tabs = names.map(title=>({title,hidden:!['PEUGEOT','FIAT','OFERTAS Y PROMOCIONES'].includes(title)}));
    if (mg !== 'ausente') tabs.unshift({title:'MG',hidden:mg === 'oculta'});
    const read = async ({title}: {title:string}) => {
      spreadsheetReads.push(title);
      if (title === 'PEUGEOT') return [['inválido']];
      return [
        ['DICIEMBRE 2026'],
        ['CÓDIGO','MODELO','TIPO','CUOTAS','VALOR BÁSICO','CUOTA PURA','CUOTA 1','NORMAL 1 PAGO','NORMAL 3 PAGO','ULTRA','CUOTAS'],
        ['','','','','','','','','','','2 A 84'],
        ['F1','Modelo sintético','80/20',84,100000,1000,800,300,400,500,1200],
      ];
    };
    const queries: Array<{ sql:string; values?:unknown[] }> = [];
    const db = { query: async (sql:string,values?:unknown[]) => {
      queries.push({sql,values});
      return {rows:sql.includes('returning id') ? [{id:'fixture'}] : []};
    }} as unknown as PoolClient;
    const results = await publishPriceSheet(db,'fixture-admin','synthetic',tabs,read);
    assert.deepEqual(results.map(row=>[row.brand,row.status]),[['Peugeot','error'],['Fiat','published']]);
    assert.deepEqual(spreadsheetReads,['PEUGEOT','FIAT']);
    assert.ok(queries.some(query=>query.sql==='rollback to savepoint sheet_brand'));
    assert.equal(queries.filter(query=>query.sql.startsWith('insert into public.price_list_versions')).length,1);
    const archived = queries.filter(query=>query.sql.includes('archived_at'));
    assert.deepEqual(archived.map(q=>q.values?.[0]),[['Renault','Jeep/RAM','Citroën','Leapmotor']]);
    assert.ok(queries.every(q=>!JSON.stringify(q.values ?? []).includes('"MG"')));
  });
}
