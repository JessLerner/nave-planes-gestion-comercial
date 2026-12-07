import test from 'node:test';
import assert from 'node:assert/strict';
import { foxCutRequest, selectFoxCommercialCut } from './foxCommercialCut';

const scope = { teamIds: ['team-a'], sellerId: 'seller-1' };
const counts = { total_leads: 4, sin_gestion: 0, con_gestion: 4, abiertos: 2, cerrados: 2, vendidos: 1 };
const sample = { success: true, ready: true, summary: { snapshot_date: '2026-11-27' },
  sync: { lastSuccessfulRun: { snapshot_date: '2026-11-28T00:00:00Z', period_start: '2026-11-01', period_end: '2026-11-30' } },
  bySeller: [
    { ...counts, team_id: 'team-a', seller_id: 'seller-1' },
    { ...counts, team_id: 'team-b', seller_id: 'seller-1' },
    { ...counts, team_id: 'team-a', seller_id: 'seller-2' },
  ],
};

test('consulta el endpoint de lectura con filtros por ID de equipo', () => {
  assert.equal(foxCutRequest(scope), '/api/fox-leads-metrics?teamId=team-a');
  assert.equal(foxCutRequest({ ...scope, teamIds: ['team-a', 'team-b'] }), '/api/fox-leads-metrics?teamId=all');
  assert.equal(foxCutRequest({ ...scope, teamIds: [] }), null);
});

test('el corte usa IDs de equipo y vendedor; un cero observado en una fila existente se conserva', () => {
  assert.deepEqual(selectFoxCommercialCut(sample, scope), { date: '2026-11-28', counts });
  assert.equal(selectFoxCommercialCut(sample, { ...scope, sellerId: '' })?.counts.total_leads, 8);
  assert.equal(selectFoxCommercialCut({ ...sample, sync: undefined }, scope)?.date, '2026-11-27');
});

test('un corte ausente, vacío o sin el vendedor sigue siendo sin datos', () => {
  assert.equal(selectFoxCommercialCut({ ...sample, ready: false }, scope), null);
  assert.equal(selectFoxCommercialCut({ ...sample, bySeller: [] }, scope), null);
  assert.equal(selectFoxCommercialCut(sample, { ...scope, sellerId: 'ausente' }), null);
  assert.equal(selectFoxCommercialCut({ ...sample, bySeller: [{ ...sample.bySeller[0], total_leads: 0 }] }, scope), null);
});
