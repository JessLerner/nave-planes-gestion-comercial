import { scoringStateGroup } from '../../src/services/scoring/pacingScoring';
import type { ExternalPresentationRow } from '../../src/types/external-presentations';

const scoringResults = new Set(['APROBADO', 'RECHAZADO', 'PENDIENTE', 'ANULADO', 'VENCIDO']);

export type ExternalPresentationEvidence = {
  operationId: string;
  brand: string;
  subscription: string;
  scoringStatus: string | null;
  externalPresentedAt: string | null;
  internalConfirmedAt: string | null;
};

// A3 supplies the verified evidence. This consumer never resolves a Scoring row.
export type ExternalPresentationSource = (actorId: string) => Promise<readonly ExternalPresentationEvidence[] | null>;

export type ScopedExternalOperation = {
  id: string;
  client_name: string;
  brand: string;
  subscription_number: string | null;
  confirmed_at: string | null;
};

export function externalPresentationRows(evidence: readonly ExternalPresentationEvidence[], scope: readonly ScopedExternalOperation[]): ExternalPresentationRow[] {
  const byId = new Map<string, ExternalPresentationEvidence | null>();
  for (const link of evidence) byId.set(link.operationId, byId.has(link.operationId) ? null : link);
  return scope.flatMap(sale => {
    const link = byId.get(sale.id);
    if (!link || sale.confirmed_at || link.internalConfirmedAt ||
      !link.subscription.trim()) return [];
    const scoringStatus = scoringStateGroup(link.scoringStatus ?? undefined);
    return [{
      id: sale.id, client_name: sale.client_name, brand: sale.brand,
      subscription_number: link.subscription, scoring_status: scoringResults.has(scoringStatus) ? scoringStatus : null,
      external_presented_at: link.externalPresentedAt,
    }];
  });
}
