import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Report } from './PacingDashboard';
import type { GoalConfiguration } from './goalConfiguration';
import { achievement, commercialResults, cumulativeSales } from './resultsData';

const team = { id: 'a', name: 'Equipo A', supervisor: 'Supervisión', manager: null, manager_id: null, target_override: null };
const seller = { id: 's', name: 'Vendedor', team_id: 'a', individual_target: 99 };
const period = { id: 'period', start: '2026-12-31', end: '2027-01-05', exclusions: ['2027-01-01'], open: true, target: 5 };
const report: Report = { period, today:'2027-01-02', month:'2027-01', periods:[period], teams:[team], sellers:[seller], current_roster:[],
  sales:[{ team_id:'a', seller_id:'s', brand:'Fiat', count: 200 }],
  cantadas:[{ team_id:'a', seller_id:'s', brand:'Fiat', count:80 }],
  confirmations:[{ team_id:'a', seller_id:'s', brand:'Fiat', count:27 }] };
const goals: GoalConfiguration = { periodId:period.id, periods:[period], teamLabels:[team],
  targets:[{ kind:'assigned_seller', recipient_id:'s', recipient_name:'Vendedor', team_id:'a', editable:true }],
  history:[{ id:'1', kind:'assigned_seller', brand:'__seller_total__' as never, recipient_id:'s', recipient_name:'Vendedor',
    previous_value:null, value:112, actor_name:null, changed_at:'2027-01-01', team_id:'a' }],
  totalHistory:[{ id:'2', kind:'direction', team_id:null, value:120, proposal_id:null, actor_name:null, changed_at:'2027-01-01' }] };

test('Resultados separa asignación, cumplimiento y Presentadas y relee objetivos persistidos', () => {
  const first = commercialResults(report, goals, 'admin');
  assert.equal(first.sales,80);
  assert.equal(first.presented,27);
  assert.equal(first.teams[0].sellers[0].target,112);
  assert.equal(achievement(first.totalAssigned.amount,first.companyGoal)?.toFixed(1),'93.3');
  assert.equal(achievement(first.sales,first.companyGoal)?.toFixed(1),'66.7');
  assert.equal(first.byBrand.find(row => row.brand === 'Fiat')?.sales,80);
  assert.equal(first.byBrand.length,6);
  const next = commercialResults(report, { ...goals, history:[{ ...goals.history[0], value:100 }] }, 'admin');
  assert.equal(achievement(next.sales,next.totalAssigned.amount),80);
  assert.equal(achievement(first.sales,0),null);
});

test('Distingue cero observado, futuro, histórico sin cobertura y meta parcial', () => {
  assert.equal(commercialResults({ ...report, cantadas:[] }, goals, 'admin').sales,0);
  const future = commercialResults({ ...report, today:'2026-12-30', cantadas:[], period:{ ...period, open:false } }, goals, 'supervisor');
  assert.equal(future.sales,null);
  assert.equal(future.projection(future.sales),null);
  const history = commercialResults({ ...report, today:'2027-01-06', period:{ ...period, open:false }, cantadas:[] }, goals, 'supervisor');
  assert.equal(history.sales,null);
  assert.equal(history.teams[0].sellers[0].target,112);
  const incomplete = commercialResults(report, { ...goals, targets:[...goals.targets,
    { kind:'assigned_seller', recipient_id:'s2', recipient_name:'Sin objetivo', team_id:'a', editable:true }] }, 'admin');
  assert.deepEqual(incomplete.totalAssigned,{amount:112,complete:false});
  assert.equal(incomplete.teams[0].assignedAchievement,null);
});

test('La evolución conserva fechas reales y usa días hábiles del período comercial', () => {
  const daily = [{ day:'2027-01-01', units:3 },{ day:'2027-01-02', units:2 }];
  const points = cumulativeSales(period,'2027-01-02',daily,20,null,false);
  assert.deepEqual(points.map(row => row.day),['2026-12-31','2027-01-01','2027-01-02','2027-01-04','2027-01-05']);
  assert.equal(points[0].actual,null);
  assert.equal(points[1].proposed,points[0].proposed);
  assert.equal(points[2].actual,5);
  assert.equal(points[3].actual,null);
  assert.equal(points[4].proposed,20);
});
