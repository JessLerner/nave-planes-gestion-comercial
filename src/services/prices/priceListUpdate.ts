/** Pure planning contract. Persistence must create a new draft transactionally,
 * verify the base version is still current, and enforce administrator access. */
export type PlanRecord<T> = { id: string; data: T; source: { versionId: string; documentId: string | null } };
export type ListVersion<T> = { id: string; brand: string; items: PlanRecord<T>[] };
export type IncomingPlan<T> = { id: string; data: T; documentId: string };
export type PlanDecision =
  | { action: 'keep'; baseId: string }
  | { action: 'remove'; baseId: string }
  | { action: 'add'; incomingId: string }
  | { action: 'replace'; baseId: string; incomingId: string; confirmed: boolean };
export type PlanChange = { action: 'kept' | 'removed' | 'added' | 'changed'; baseId?: string; incomingId?: string; approval: 'preserve' | 'review' | 'none' };
export type UpdatePlan<T> = { baseVersionId: string; brand: string; items: PlanRecord<T>[]; changes: PlanChange[] };

/** Identifiers are opaque; replacement is never guessed from a model name.
 * Data is a complete snapshot including segments, subscriptions and terms.
 * Approval references are deliberately not copied into changed records. */
export function preparePriceListUpdate<T>(input: {
  base: ListVersion<T>; incoming: IncomingPlan<T>[]; mode: 'partial' | 'full';
  confirmFullReplacement?: boolean; decisions: PlanDecision[];
}): UpdatePlan<T> {
  const { base, incoming, decisions, mode } = input;
  if (!base.id || !base.brand || !['partial', 'full'].includes(mode)) throw new Error('Versión o modalidad inválida.');
  if (mode === 'full' && input.confirmFullReplacement !== true) throw new Error('El reemplazo completo requiere confirmación explícita.');
  const baseMap = new Map(base.items.map(item => [item.id, item]));
  const incomingMap = new Map(incoming.map(item => [item.id, item]));
  if (baseMap.size !== base.items.length || incomingMap.size !== incoming.length || base.items.some(item => !item.id) || incoming.some(item => !item.id || !item.documentId)) throw new Error('Identificadores duplicados o procedencia incompleta.');
  const usedBase = new Set<string>(); const usedIncoming = new Set<string>();
  const selected: PlanRecord<T>[] = []; const changes: PlanChange[] = [];
  for (const decision of decisions) {
    const baseId = 'baseId' in decision ? decision.baseId : undefined;
    const incomingId = 'incomingId' in decision ? decision.incomingId : undefined;
    if (baseId && (!baseMap.has(baseId) || usedBase.has(baseId))) throw new Error('Correspondencia de plan base inválida o ambigua.');
    if (incomingId && (!incomingMap.has(incomingId) || usedIncoming.has(incomingId))) throw new Error('Registro entrante inválido o ambiguo.');
    if (baseId) usedBase.add(baseId);
    if (incomingId) usedIncoming.add(incomingId);
    if (decision.action === 'keep') {
      selected.push(structuredClone(baseMap.get(decision.baseId)!));
      changes.push({ action: 'kept', baseId, approval: 'preserve' });
    } else if (decision.action === 'remove') {
      changes.push({ action: 'removed', baseId, approval: 'none' });
    } else if (decision.action === 'add' || decision.action === 'replace') {
      if (decision.action === 'replace' && decision.confirmed !== true) throw new Error('La correspondencia requiere confirmación explícita.');
      const item = incomingMap.get(decision.incomingId)!;
      selected.push({ id: item.id, data: structuredClone(item.data), source: { versionId: base.id, documentId: item.documentId } });
      changes.push({ action: decision.action === 'add' ? 'added' : 'changed', baseId, incomingId, approval: 'review' });
    } else throw new Error('Decisión inválida.');
  }
  if (mode === 'partial') {
    for (const item of base.items) if (!usedBase.has(item.id)) {
      selected.push(structuredClone(item)); changes.push({ action: 'kept', baseId: item.id, approval: 'preserve' });
    }
  } else {
    for (const item of base.items) if (!usedBase.has(item.id)) changes.push({ action: 'removed', baseId: item.id, approval: 'none' });
  }
  if (usedIncoming.size !== incoming.length) throw new Error('Cada registro entrante requiere una decisión explícita.');
  if (new Set(selected.map(item => item.id)).size !== selected.length) throw new Error('La versión resultante contiene identificadores duplicados.');
  return { baseVersionId: base.id, brand: base.brand, items: selected, changes };
}
