import assert from 'node:assert/strict';
import test from 'node:test';
import { matchingPersistedCut } from './connectorReconciliation';

test('sólo reconoce un corte vigente con período y extracción exactos', () => {
  const pending = {periodStart:'2026-11-01',periodEnd:'2026-11-30',extractedAt:'2026-11-30T06:07:03.817Z'};
  const cut = {success:true,ready:true,summary:{total_leads:2},sync:{status:'success',lastSuccessfulRun:{period_start:pending.periodStart,period_end:pending.periodEnd,extracted_at:pending.extractedAt,created_at:'2026-11-30T06:07:14Z'}}};
  assert.equal(matchingPersistedCut(cut,pending).found,true);
  assert.equal(matchingPersistedCut(cut,{...pending,extractedAt:'2026-11-30T06:07:04Z'}).found,false);
  assert.equal(matchingPersistedCut({...cut,ready:false},pending).found,false);
  assert.equal(matchingPersistedCut({...cut,summary:{total_leads:0}},pending).found,false);
});
