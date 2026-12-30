import type { Pool } from 'pg';
import { scoringScope } from './scoring-scope';
import { readScoringSnapshot, type ScoringSnapshotStore } from './scoring-snapshot';
import type { ScoringSourceRow } from '../../src/types';
import { resolveScoringOperation, type ScopedOperationV1 } from './commercial-scoring-identity';

export type PresentationCandidate = ScopedOperationV1 & { teamId: string; internalConfirmedAt: string | null };

export function reconcileScoringPresentations(rows: readonly ScoringSourceRow[], candidates: readonly PresentationCandidate[]) {
  const statesByOperation = new Map<string, Set<string>>();
  const links: { operationId: string; teamId: string; linkMethod: string; internalConfirmedAt: string | null; externalPresentedAt: null; observedState: string | null }[] = [];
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
    const current = statesByOperation.get(result.operationId);
    const observed = row.observed_category?.trim().toUpperCase() || '';
    if (current) {
      current.add(observed);
      continue;
    }
    statesByOperation.set(result.operationId, new Set([observed]));
    const operation = byId.get(result.operationId);
    if (operation) links.push({ operationId: operation.operationId, teamId: operation.teamId,
      linkMethod: result.linkMethod, internalConfirmedAt: operation.internalConfirmedAt, externalPresentedAt: null, observedState: null });
    if (operation && !operation.internalConfirmedAt) {
      counts.set(operation.teamId, (counts.get(operation.teamId) ?? 0) + 1);
    }
  }
  for (const link of links) {
    const states = statesByOperation.get(link.operationId);
    if (states?.size === 1) link.observedState = [...states][0] || null;
  }
  for (const [team_id, count] of counts) externalUndated.push({ team_id, count });
  return { externalUndated, pending, links };
}

/** Caller supplies candidates authorized by its own handler; Scoring still applies its own actor scope. */
export async function readScoringPresentationEvidence(
  db: Pool,
  store: ScoringSnapshotStore | undefined,
  actor: Parameters<typeof scoringScope>[2],
  loadCandidates: () => Promise<readonly PresentationCandidate[]>,
) {
  if (!store) return { status: 'pending', reason: 'snapshot_binding_missing' } as const;
  try {
    const snapshot = await readScoringSnapshot(store);
    if (snapshot.status !== 'available') return { status: 'pending', reason: 'snapshot_not_current' } as const;
    const scoped = await scoringScope(db, snapshot.rows, actor);
    if (!scoped.rows) return { status: 'pending', reason: 'scoring_scope_unavailable' } as const;
    return { status: 'available', ...reconcileScoringPresentations(scoped.rows, await loadCandidates()) } as const;
  } catch {
    return { status: 'pending', reason: 'scoped_read_failed' } as const;
  }
}