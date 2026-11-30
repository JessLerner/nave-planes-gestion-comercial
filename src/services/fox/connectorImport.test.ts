import assert from 'node:assert/strict';
import test from 'node:test';
import { importConnectorReport } from './connectorImport';

test('conector procesa reporte sintético con sesión simulada y verifica el corte sin red', async context => {
  const csv = 'ID,Estado,Nombre\nsynthetic-1,Sin gestión,PRIVATE-SENTINEL\n';
  const base64 = Buffer.from(csv,'utf8').toString('base64');
  let calls = 0;
  context.mock.method(globalThis, 'fetch', async (url:string | URL | Request, options?:RequestInit) => {
    calls++;
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer synthetic');
    if (url === '/api/fox-leads-import') {
      const payload = String(options?.body);
      assert.equal(payload.includes('PRIVATE-SENTINEL'),false);
      assert.equal(JSON.parse(payload).leads.length,1);
      return Response.json({success:true,runId:'synthetic-run',stored:1});
    }
    assert.equal(url,'/api/fox-leads-metrics');
    return Response.json({success:true,ready:true,summary:{total_leads:1},sync:{status:'success',lastSuccessfulRun:{snapshot_date:'2026-11-30',period_start:'2026-11-01',period_end:'2026-11-30',extracted_at:'2026-11-29T20:56:00Z'}}});
  });
  const result = await importConnectorReport({accessToken:'synthetic',base64,periodStart:'2026-11-01',periodEnd:'2026-11-30',extractedAt:'2026-11-29T20:56:00Z'});
  assert.equal(result.runId,'synthetic-run'); assert.equal(calls,2);
});

test('sesión rechazada detiene el circuito antes de confirmar métricas', async context => {
  let calls = 0;
  context.mock.method(globalThis, 'fetch', async () => {calls++;return Response.json({success:false,message:'Sesión vencida'}, {status:401});});
  const base64 = Buffer.from('ID,Estado\nsynthetic-1,Sin gestión\n','utf8').toString('base64');
  await assert.rejects(importConnectorReport({accessToken:'expired',base64,periodStart:'2026-11-01',periodEnd:'2026-11-30',extractedAt:'2026-11-29T20:56:00Z'}),/Sesión vencida/);
  assert.equal(calls,1);
});
