import type { ScoringSourceRow } from '../../types';

export function isPendingScoringLink(row: ScoringSourceRow) {
  return Boolean(row.unlinked || (row.assignment && !row.assignment.manual));
}

export function scoringTeamSelection(rows: ScoringSourceRow[], selectedTeamId: string, role: string) {
  if (selectedTeamId === 'all' || role === 'supervisor') {
    return { rows, canFilterPending: role === 'admin' || role === 'direccion' };
  }
  return {
    rows: rows.filter(row => row.teamId === selectedTeamId && !isPendingScoringLink(row)),
    canFilterPending: false,
  };
}
