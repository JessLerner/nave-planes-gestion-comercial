import type { Seller, Team, SalesOperation } from '../types';

export function individualRoster<T extends Pick<Seller, 'active' | 'staff_member_id'>>(
  sellers: readonly T[], teams: readonly Pick<Team, 'supervisor_staff_id'>[],
) {
  const supervisors = new Set(teams.map(team => team.supervisor_staff_id).filter(Boolean));
  return sellers.filter(s => s.active && !supervisors.has(s.staff_member_id));
}

// Team totals include eligible operations even when the contributor has no individual goal.
export function teamSalesCount(teamId: string, operations: readonly Pick<SalesOperation, 'team_id' | 'status'>[]) {
  return operations.filter(op => op.team_id === teamId && op.status !== 'caido').length;
}
