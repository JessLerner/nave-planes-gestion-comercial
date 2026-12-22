import type { BatchMember, planRosterBatch } from './roster-batch-plan';
import { ReviewError } from './confirm-roster';

type Plan = ReturnType<typeof planRosterBatch>;
export type Approval = { line: number; action: 'hire' | 'update' | 'reactivate' }
  | { id: string; action: 'terminate'; date: string; reason: string };
export function operation(entry: Plan['changes'][number]) {
  return !entry.member ? 'hire' : entry.member.active ? 'update' : 'reactivate';
}

function invalid(message: string): never { throw new ReviewError(409, message); }

export function approvedPlan(plan: Plan, members: BatchMember[], input: unknown, manual: boolean, today: string) {
  if (!Array.isArray(input) || !input.length || input.length > plan.changes.length + plan.departures.length) {
    throw new ReviewError(400, 'Aprobá cada operación antes de confirmar.');
  }
  const changes: Plan['changes'] = [];
  const departures: { id: string; date: string; reason: string }[] = [];
  const approved = new Set<string>();
  for (const item of input as Approval[]) {
    if (!item || typeof item !== 'object') throw new ReviewError(400, 'Aprobación inválida.');
    if (item.action === 'terminate') {
      const member = plan.departures.find(m => m.id === item.id);
      if (manual || !member?.dni || member.linked || member.protected || member.notice || approved.has(item.id)
          || plan.summary.errors.length) invalid('Revisá identidades, accesos, avisos y ausencias antes de autorizar la baja.');
      if (typeof item.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.date) || item.date > today ||
          !Number.isFinite(Date.parse(item.date)) || new Date(item.date).toISOString().slice(0,10) !== item.date ||
          typeof item.reason !== 'string' || !item.reason.trim() || item.reason.length > 2000) {
        throw new ReviewError(400, 'Indicá fecha efectiva válida hasta hoy y motivo de desvinculación.');
      }
      approved.add(item.id);
      departures.push({ id: item.id, date: item.date, reason: item.reason.trim() });
    } else {
      const entry = plan.changes.find(e => e.row.line === item.line);
      if (!entry || item.action !== operation(entry) || approved.has(entry.key) || entry.incomplete ||
          (manual && entry.member) || plan.summary.errors.some(e => !e.line || e.line === item.line)) {
        invalid('La operación cambió o tiene errores. Revisá la fila y volvé a aprobar.');
      }
      if (entry.member?.linked && (entry.role?.id !== entry.member.role || !entry.member.active)) {
        invalid('Revisá la cuenta vinculada antes de cambiar el cargo o reactivar.');
      }
      approved.add(entry.key);
      changes.push(entry);
    }
  }
  // No selected row may inherit a proposed change that was not approved.
  const pending = new Set(plan.changes.filter(e => !approved.has(e.key)).map(e => e.key));
  const leaving = new Set(departures.map(d => d.id));
  const graph = new Map(members.filter(m => m.active).map(m => [m.id, { parent: m.parent, manager: m.manager }]));
  for (const change of changes) graph.set(change.key, change);
  for (const id of leaving) graph.delete(id);
  for (const [key, node] of graph) {
    if ([node.parent, node.manager].some(id => id && leaving.has(id))) {
      invalid('Reasigná a las personas a cargo antes de autorizar la baja.');
    }
    if (!approved.has(key)) continue;
    const visited = new Set<string>();
    let current: string | null = key;
    while (current) {
      const ancestor = graph.get(current);
      if (!ancestor || visited.has(current) || pending.has(current) || (ancestor.manager && pending.has(ancestor.manager))) {
        invalid('Aprobá también los cambios de responsables y gerencias o corregí la jerarquía.');
      }
      visited.add(current);
      current = ancestor.parent;
    }
  }
  return { changes, departures };
}
