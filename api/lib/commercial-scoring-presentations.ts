import type { ScoringSourceRow } from '../../src/types';
import { resolveScoringOperation, type ScopedOperationV1 } from './commercial-scoring-identity';

export type PresentationCandidate = ScopedOperationV1 & { teamId: string; internalConfirmedAt: string | null };

export function reconcileScoringPresentations(rows: readonly ScoringSourceRow[], candidates: readonly PresentationCandidate[]) {
  const seen = new Set<string>();
  const links: { operationId: string; teamId: string; linkMethod: string; internalConfirmedAt: string | null; externalPresentedAt: null }[] = [];
  const externalUndated: { team_id: string; count: number }[] = [];
  const counts = new Map<string, number>();
  const pending = { unmatched: 0, ambiguous: 0, contradiction: 0, unlinked: 0 };
  const byTeam = new Map<string, PresentationCandidate[]>();
  const byId = new Map(candidates.map(row => [row.operationId, row]));
  for (const candidate of candidates) {
    const team = byTeam.get(candidate.teamId) ?? [];
    team.push(candidate);
    byTeam.set(candidate.teamId, team);
  }
  for (const row of rows) {
    if (!row.teamId || row.unlinked) {
      pending.unlinked++;
      continue;
    }
    const team = byTeam.get(row.teamId);
    if (!team) continue;
    const result = resolveScoringOperation({
      schemaVersion: 1, sheetRowId: row.id, brand: row.brand,
      sx: row.subscription_number, model: row.details?.MODELO, effectiveAt: null,
    }, team);
    if (result.status === 'pending') {
      pending[result.reason]++;
      continue;
    }
    if (seen.has(result.operationId)) continue;
    seen.add(result.operationId);
    const operation = byId.get(result.operationId);
    if (operation) links.push({ operationId: operation.operationId, teamId: operation.teamId,
      linkMethod: result.linkMethod, internalConfirmedAt: operation.internalConfirmedAt, externalPresentedAt: null });
    if (operation && !operation.internalConfirmedAt) {
      counts.set(operation.teamId, (counts.get(operation.teamId) ?? 0) + 1);
    }
  }
  for (const [team_id, count] of counts) externalUndated.push({ team_id, count });
  return { externalUndated, pending, links };
}
