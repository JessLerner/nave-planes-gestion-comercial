export type CommercialIdentityV1 = {
  brand?: string;
  sx?: string;
  givenNames?: string;
  surnames?: string;
  model?: string;
  sellerId?: string;
};

export type ScopedOperationV1 = CommercialIdentityV1 & { operationId: string };
export type ScoringEvidenceV1 = CommercialIdentityV1 & {
  schemaVersion: 1;
  sheetRowId: string;
  explicitOperationId?: string;
  effectiveAt: string | null;
};

const dimensions = ['brand', 'sx', 'givenNames', 'surnames', 'model', 'sellerId'] as const;
const normalized = (value?: string) => value?.normalize('NFD').replace(/\p{M}+/gu, '')
  .trim().replace(/\s+/g, ' ').toUpperCase() || '';

/** Both arguments must come from authorized, server-side reads. */
export function resolveScoringOperation(
  evidence: ScoringEvidenceV1,
  operations: readonly ScopedOperationV1[],
) {
  const compare = (operation: ScopedOperationV1) => {
    const pairs = dimensions.map(key => ({ key, expected: normalized(evidence[key]), actual: normalized(operation[key]) }));
    return {
      matchedFields: pairs.filter(({ expected, actual }) => expected && actual && expected === actual).map(({ key }) => key),
      contradiction: pairs.some(({ expected, actual }) => expected && actual && expected !== actual),
    };
  };
  const resolve = (rows: readonly ScopedOperationV1[], method: 'explicit' | 'brand_sx' | 'four_fields') => {
    if (rows.length !== 1) return { status: 'pending', reason: rows.length ? 'ambiguous' : 'unmatched' } as const;
    const comparison = compare(rows[0]);
    if (comparison.contradiction) return { status: 'pending', reason: 'contradiction' } as const;
    return { status: 'matched', linkMethod: method, matchedFields: comparison.matchedFields, operationId: rows[0].operationId, effectiveAt: evidence.effectiveAt } as const;
  };
  if (evidence.explicitOperationId) {
    return resolve(operations.filter(row => row.operationId === evidence.explicitOperationId), 'explicit');
  }
  const brand = normalized(evidence.brand);
  const sx = normalized(evidence.sx);
  const exact = operations.filter(row => brand && sx && normalized(row.brand) === brand && normalized(row.sx) === sx);
  if (exact.length) return resolve(exact, 'brand_sx');
  return resolve(operations.filter(row => {
    const comparison = compare(row);
    return comparison.matchedFields.length >= 4 && !comparison.contradiction;
  }), 'four_fields');
}
