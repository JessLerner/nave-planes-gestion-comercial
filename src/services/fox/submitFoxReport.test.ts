import assert from 'node:assert/strict';
import test from 'node:test';
import { submitFoxReport } from './submitFoxReport';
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
