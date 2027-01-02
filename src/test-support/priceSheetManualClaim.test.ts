import assert from 'node:assert/strict';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { claimSheetJob } from '../../api/price-sheet-jobs';

test('el reclamo manual sólo puede tomar o repetir el ID reservado', async () => {
  for (const replay of [false,true]) {
    const calls:unknown[][] = [];
    const db = {query: async (sql:string,params?:unknown[]) => {
      if (sql.includes('insert into public.price_sheet_claims')) return {rowCount:replay?0:1};
      if (sql.includes('lease_id=$1')) {
        assert.match(sql,/\bid=\$2/);
        calls.push(params ?? []);
        return {rows:[{id:'pedido'}]};
      }
      return {rows:[]};
    }} as unknown as PoolClient;
    assert.deepEqual(await claimSheetJob(db,'lease','pedido'),{id:'pedido'});
    assert.deepEqual(calls,[['lease','pedido']]);
  }
});
