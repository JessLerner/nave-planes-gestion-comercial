import assert from 'node:assert/strict';
import test from 'node:test';
import { individualRoster, teamSalesCount } from './individualRoster';

test('110 activos con 10 supervisores dejan 100 individuales y cada venta grupal suma una vez', () => {
  const teams = Array.from({ length: 10 }, (_, i) => ({ supervisor_staff_id: String(i) }));
  const sellers = Array.from({ length: 110 }, (_, i) => ({
    active: true, staff_member_id: String(i), team_id: String(i % 10),
  }));
  const roster = individualRoster(sellers, teams);
  assert.deepEqual(roster, sellers.slice(10));
  assert.equal(roster.filter(s => s.team_id === '0').length, 10);
  const ops = [sellers[0], sellers[10], sellers[1]].map(s => ({
    team_id: s.team_id, seller_id: s.staff_member_id, status: 'apto_fabrica' as const,
  }));
  assert.equal(teamSalesCount('0', [...ops, { ...ops[0], status: 'caido' }]), 2);
});
