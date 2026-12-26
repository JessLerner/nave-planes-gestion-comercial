import test from 'node:test';
import assert from 'node:assert/strict';
import { foxExtractionDate, selectFoxMonth, foxCutRequest, selectFoxCommercialCut } from './foxCommercialCut';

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

const past = '2026-11', current = '2026-12';
const archive = {
  success: true, ready: true,
  months: [{month:past,period_start:'2026-11-01',period_end:'2026-11-30'}],
  byTeam: [{...counts,month:past,team_id:'team-a',manager_staff_id:'m'}],
  bySeller: [...sample.bySeller.map(row=>({...row,month:past})), {...sample.bySeller[0],month:'2026-10'}],
};

test('mes cerrado usa sólo agregados del mes y del alcance solicitado', () => {
  assert.equal(foxCutRequest(scope,past,current), '/api/fox-monthly-history?teamId=team-a');
  assert.equal(foxCutRequest(scope,current,current), '/api/fox-leads-metrics?teamId=team-a');
  assert.equal(foxCutRequest(scope,'2027-01',current), null);
  assert.deepEqual(selectFoxMonth(archive,scope,past,current), {date:'2026-11-30',counts});
  assert.deepEqual(selectFoxMonth(archive,{...scope,sellerId:'',managerId:'m'},past,current)?.counts,counts);
  assert.equal(selectFoxMonth(archive,{...scope,managerId:'otro'},past,current),null);
  assert.equal(selectFoxMonth(archive,{...scope,sellerId:'otro'},past,current),null);
  assert.equal(selectFoxMonth({...archive,bySeller:undefined},scope,past,current),null);
  assert.equal(selectFoxMonth(archive,scope,'2026-10',current),null);
  assert.equal(selectFoxMonth(sample,scope,past,current),null);
});
test('el cambio de mes oculta la cartera anterior aunque aún sea la última corrida', () => {
  const active = {...sample,sync:{...sample.sync,status:'success'}};
  assert.deepEqual(selectFoxMonth(active,scope,past,past)?.counts,counts);
  assert.equal(selectFoxMonth(active,scope,current,current),null);
  assert.equal(selectFoxMonth({...active,summary:{snapshot_date:'2026-10-31'}},scope,past,past),null);
});

test('Fox distingue extracción ART de fecha nominal futura', () => {
  const source = (extracted_at: string) => ({ sync: { lastSuccessfulRun: { snapshot_date: '2026-12-31', extracted_at } } });
  assert.equal(foxExtractionDate(source('2026-12-16T03:26:19Z'), '2026-12-17'), '2026-12-16');
  assert.equal(foxExtractionDate(source('2026-12-16T02:00:00Z'), '2026-12-17'), '2026-12-15');
  assert.equal(foxExtractionDate(source('2026-12-31T12:00:00Z'), '2026-12-17'), null);
  assert.equal(foxExtractionDate(sample, '2026-12-17'), null);
});

test('el alcance general de Pacing incluye la cartera sin equipo igual que CRM', () => {
  const globalScope = { teamIds: ['team-a'], sellerId: '', allCrm: true };
  assert.equal(foxCutRequest(globalScope, '2026-12', '2026-12'), '/api/fox-leads-metrics?teamId=all');
  const summary = { ...counts, snapshot_date: '2026-12-26' };
  assert.deepEqual(selectFoxCommercialCut({ success: true, ready: true, summary, bySeller: [] }, globalScope)?.counts, counts);
});
