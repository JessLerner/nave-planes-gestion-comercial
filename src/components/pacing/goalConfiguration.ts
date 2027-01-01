import { COMMERCIAL_GOAL_BRANDS, type CommercialGoalsReport } from '../../utils/commercialGoals';
import type { TotalGoalRevision } from './TotalGoalControls';
import type { Report } from './PacingDashboard';

type Change = {
  kind: 'official_brand' | 'assigned_seller' | 'direction' | 'manager' | 'approval';
  recipientId?: string | null;
  brand?: string;
  proposalId?: string;
  expectedRevision: string | null;
};
type SavedGoal = { id: string; value: number };
export type GoalField = { key: string; label: string; saved?: SavedGoal; change?: Change; placeholder?: string };
type TeamLabel = { id: string; name: string; supervisor: string | null };
type NamedTotalRevision = TotalGoalRevision & { actor_name: string | null; changed_at: string };
export type GoalConfiguration = CommercialGoalsReport & { totalHistory: NamedTotalRevision[]; teamLabels: TeamLabel[] };
export type Draft = Record<string, string>;
export type TeamGoals = TeamLabel & {
  proposed: GoalField; sellers: GoalField[]; manager: GoalField; approval: GoalField; priorProposal?: SavedGoal;
};

export function goalConfiguration(data: GoalConfiguration, open: boolean, role: string, historicalRoster?: Report) {
  const direction = open && (role === 'admin' || role === 'direccion');
  const manager = open && role === 'gerente';
  const totalHeads = new Map<string, NamedTotalRevision>();
  for (const row of data.totalHistory) {
    const key = row.kind + ':' + (row.team_id ?? '');
    if (!totalHeads.has(key)) totalHeads.set(key, row);
  }
  const total = (kind: 'direction' | 'manager' | 'approval', label: string, team: string | null, editable: boolean, proposalId?: string): GoalField => {
    const key = kind + ':' + (team ?? '');
    const saved = totalHeads.get(key);
    return { key, label, saved, change: editable ? { kind, recipientId: team, expectedRevision: saved?.id ?? null, proposalId } : undefined };
  };

  const sellerHeads = new Map<string, GoalConfiguration['history'][number]>();
  const brandHeads = new Map<string, SavedGoal>();
  for (const row of data.history) {
    if (row.kind === 'assigned_seller' && String(row.brand) === '__seller_total__' && !sellerHeads.has(row.recipient_id)) {
      sellerHeads.set(row.recipient_id, row);
    }
    if (row.kind === 'official_brand' && !brandHeads.has(row.brand)) brandHeads.set(row.brand, row);
  }
  const brands = COMMERCIAL_GOAL_BRANDS.map(brand => {
    const saved = brandHeads.get(brand);
    return { key: 'brand:' + brand, label: brand, saved,
      change: direction ? { kind: 'official_brand' as const, brand, expectedRevision: saved?.id ?? null } : undefined };
  });
  const sellersByTeam = new Map<string, GoalField[]>();
  const addSeller = (id: string, label: string, team: string | null | undefined, editable: boolean) => {
    const key = team ?? '';
    const sellers = sellersByTeam.get(key) ?? [];
    const saved = sellerHeads.get(id);
    sellers.push({ key: 'seller:' + id, label, saved, change: editable
      ? { kind: 'assigned_seller', recipientId: id, expectedRevision: saved?.id ?? null } : undefined });
    sellersByTeam.set(key, sellers);
  };
  if (open) {
    for (const seller of data.targets) {
      if (seller.kind === 'assigned_seller') addSeller(seller.recipient_id, seller.recipient_name, seller.team_id, seller.editable);
    }
  } else {
    for (const seller of sellerHeads.values()) addSeller(seller.recipient_id, seller.recipient_name, seller.team_id, false);
  }

  const labels = [...data.teamLabels];
  if (!open && historicalRoster && historicalRoster.period.id === data.periodId) {
    const names = new Map(historicalRoster.teams.filter(team => team.id !== 'exception').map(team => [team.id, team.name]));
    const historicalSellers = new Map<string, typeof historicalRoster.sellers[number]>();
    const ambiguous = new Set<string>();
    for (const seller of historicalRoster.sellers) {
      if (sellerHeads.has(seller.id) || !names.has(seller.team_id)) continue;
      if (historicalSellers.has(seller.id) && historicalSellers.get(seller.id)?.team_id !== seller.team_id) ambiguous.add(seller.id);
      historicalSellers.set(seller.id, seller);
    }
    for (const seller of historicalSellers.values()) {
      if (!ambiguous.has(seller.id)) addSeller(seller.id, seller.name, seller.team_id, false);
    }
    const knownTeams = new Set(labels.map(team => team.id));
    for (const [id, name] of names) {
      if (!knownTeams.has(id) && sellersByTeam.has(id)) labels.push({ id, name, supervisor: null });
    }
  }
  labels.sort((a, b) => a.name.localeCompare(b.name, 'es-AR'));
  if (sellersByTeam.has('')) labels.push({ id: '', name: 'Sin equipo registrado', supervisor: null });
  const teams: TeamGoals[] = labels.map(team => {
    const priorProposal = totalHeads.get('proposal:' + team.id);
    const mayApprove = manager && priorProposal && totalHeads.get('approval:' + team.id)?.proposal_id !== priorProposal.id;
    const approval = total('approval', 'Aprobación de propuesta previa', team.id, Boolean(mayApprove), priorProposal?.id);
    if (mayApprove) approval.placeholder = String(priorProposal.value);
    return {
      ...team, priorProposal,
      proposed: total('direction', 'Meta propuesta de ' + team.name, team.id, direction && Boolean(team.id)),
      manager: total('manager', 'Meta de Gerencia', team.id, manager && Boolean(team.id)),
      approval,
      sellers: (sellersByTeam.get(team.id) ?? []).sort((a, b) => a.label.localeCompare(b.label, 'es-AR')),
    };
  });
  const company = total('direction', 'Meta propuesta de empresa', null, direction);
  return { company, teams, brands, fields: [company, ...brands, ...teams.flatMap(team =>
    [team.proposed, team.manager, team.approval, ...team.sellers])] };
}

export const parseGoal = (value: string) => /^\d+$/.test(value) && Number(value) <= 2147483647 ? Number(value) : null;

export function displayedGoal(field: GoalField, draft: Draft) {
  const text = draft[field.key];
  return text === undefined ? field.saved?.value ?? null : parseGoal(text);
}

export type GoalTotal = { amount: number | null; complete: boolean };

export function sumGoals(goals: (number | null | GoalTotal)[]): GoalTotal {
  let amount: number | null = null;
  let complete = goals.length > 0;
  for (const goal of goals) {
    const value = typeof goal === 'object' && goal !== null ? goal.amount : goal;
    if (value !== null) amount = (amount ?? 0) + value;
    if (value === null || (typeof goal === 'object' && goal !== null && !goal.complete)) complete = false;
  }
  return { amount, complete };
}

export function goalDifference(assigned: number | null, proposed: number | null) {
  return assigned === null || proposed === null ? null : assigned - proposed;
}
