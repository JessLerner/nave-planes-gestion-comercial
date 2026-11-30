import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmFoxReport, submitFoxReport } from './submitFoxReport';
import type { FoxLeadReportPreview } from './parseFoxLeadReport';

test('transporte Fox exige sesión y envía al importador existente', async context => {
  const preview = { rows:[{leadId:'synthetic'}], invalidRows:0, totalRows:1, duplicateIds:0, sha256:'a'.repeat(64) } as FoxLeadReportPreview;
  const input = { accessToken:'synthetic', snapshotDate:'2026-11-28', periodStart:'2026-11-01', extractedAt:'2026-11-28T12:00:00Z', fileName:'synthetic.xls', preview };
  let calls = 0;
  context.mock.method(globalThis, 'fetch', async (url: string | URL | Request, options?: RequestInit) => {
    calls++;
    assert.equal(url, '/api/fox-leads-import');
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer synthetic');
    assert.equal(JSON.parse(String(options?.body)).leads.length, 1);
    return Response.json({ success:true, stored:1, runId:'synthetic' });
  });
  await assert.rejects(submitFoxReport({...input,accessToken:''}), /sesión/);
  assert.equal(calls, 0);
  assert.equal((await submitFoxReport(input)).stored, 1);
});

test('la confirmación exige período, extracción y cantidad del corte vigente', async context => {
  context.mock.method(globalThis, 'fetch', async () => Response.json({success:true,ready:true,summary:{total_leads:1},sync:{status:'success',lastSuccessfulRun:{snapshot_date:'2026-11-30',period_start:'2026-11-01',period_end:'2026-11-30',extracted_at:'2026-11-29T20:56:00Z'}}}));
  const expected = {periodStart:'2026-11-01',periodEnd:'2026-11-30',extractedAt:'2026-11-29T20:56:00Z',stored:1};
  assert.equal(await confirmFoxReport('synthetic', expected), true);
  assert.equal(await confirmFoxReport('synthetic', {...expected,stored:2}), false);
  assert.equal(await confirmFoxReport('synthetic', {...expected,extractedAt:'2026-11-29T20:55:00Z'}), false);
  assert.equal(await confirmFoxReport('', expected), false);
});
