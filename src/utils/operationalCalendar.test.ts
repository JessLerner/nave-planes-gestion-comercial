import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateWorkingDays } from './businessLogic';
import { adjacentCalendarMonth, calendarDays, isOperationalDate, periodState } from './operationalCalendar';
import { commercialStageProgress, type CommercialGoalRevision, type CommercialGoalTarget, type CommercialStageReport } from './commercialGoals';

test('el minicalendario respeta fechas válidas, lunes inicial y cambio de año', () => {
  assert.equal(isOperationalDate('2028-02-29'), true);
  assert.equal(isOperationalDate('2026-02-29'), false);
  assert.equal(isOperationalDate('2026-11-00'), false);
  assert.deepEqual(calendarDays('2026-11').slice(0, 8), [null,null,null,null,null,null,'2026-11-01','2026-11-02']);
  assert.equal(adjacentCalendarMonth('2026-12', 1), '2027-01');
});

test('un período futuro tiene cero días transcurridos y uno cerrado conserva el total', () => {
  const start = '2026-11-30', end = '2026-12-06';
  assert.equal(periodState({start,end}, '2026-11-29'), 'future');
  assert.equal(periodState({start,end}, end), 'open');
  assert.equal(periodState({start,end,closed:true}, end), 'closed');
  assert.deepEqual(calculateWorkingDays(start, end, '2026-11-29'), {
    totalWorkingDays: 6, elapsedWorkingDays: 0, remainingWorkingDays: 6, completionRate: 0,
  });
  assert.equal(calculateWorkingDays(start,end,'2026-12-07').remainingWorkingDays, 0);
  assert.equal(calculateWorkingDays(start,end,'2026-12-02').elapsedWorkingDays, 3);
});

test('avance respeta filtros y reserva el cero y el porcentaje a coberturas certificadas', () => {
  const target: CommercialGoalTarget = {kind:'assigned_seller',recipient_id:'seller',recipient_name:'Vendedor',editable:false};
  const goal: CommercialGoalRevision = {...target,id:'1',brand:'Fiat',value:8,previous_value:null,actor_name:null,changed_at:'2026-11-01'};
  const report: CommercialStageReport = { state:'open', closed:[], cantadas:[
    {brand:'Fiat',team_id:'team',seller_id:'seller',count:2},
    {brand:'Fiat',team_id:'other',seller_id:'other',count:5},
    {brand:'Jeep',team_id:'team',seller_id:'seller',count:3},
  ] };
  assert.deepEqual(commercialStageProgress('cantadas',report,goal,target,'Fiat','team','seller'),
    {count:2,percent:null,status:'Cobertura sin certificar'});
  assert.equal(commercialStageProgress('cantadas',report,goal,target,'Fiat','other','seller').count,null);
  assert.equal(commercialStageProgress('presentadas',report,goal,target,'Fiat','team','seller').count,null);
  const closed = {...report,state:'closed' as const,closed:[{revision:'1',stage:'scoring_ok' as const,result:0}]};
  assert.equal(commercialStageProgress('scoring_ok',closed,goal,target,'Fiat','','').percent,0);
  assert.equal(commercialStageProgress('cantadas',closed,goal,target,'Fiat','','').count,null);
});
