import type { BrandType } from '../types';

export const COMMERCIAL_GOAL_BRANDS = ['Peugeot', 'Fiat', 'Renault', 'Leapmotor', 'Jeep', 'Citroën'] as const satisfies readonly BrandType[];
export const COMMERCIAL_GOAL_LABELS = {
  official_brand: 'Objetivo oficial por marca',
  ideal_team: 'Objetivo ideal por equipo',
  assigned_seller: 'Objetivo asignado al vendedor',
  suggested_seller: 'Objetivo sugerido al vendedor',
} as const;

export type CommercialGoalKind = keyof typeof COMMERCIAL_GOAL_LABELS;
export type CommercialGoalTarget = {
  kind: CommercialGoalKind;
  recipient_id: string;
  recipient_name: string;
  editable: boolean;
  team_id?: string | null;
};
export type CommercialGoalRevision = {
  id: string;
  kind: CommercialGoalKind;
  brand: BrandType;
  recipient_id: string;
  recipient_name: string;
  previous_value: number | null;
  value: number;
  actor_name: string | null;
  changed_at: string;
  team_id?: string | null;
};
export type CommercialGoalsReport = {
  periods: { id: string; start: string; end: string; open: boolean }[];
  periodId: string | null;
  targets: CommercialGoalTarget[];
  history: CommercialGoalRevision[];
  stages?: CommercialStageReport;
};

export const COMMERCIAL_STAGES = { cantadas: 'Cantadas', presentadas: 'Presentadas', scoring_ok: 'Scoring OK' } as const;
export type CommercialStage = keyof typeof COMMERCIAL_STAGES;
export type CommercialStageReport = {
  state: 'future' | 'open' | 'closed';
  cantadasError?: boolean;
  cantadas: { brand: BrandType; team_id: string | null; seller_id: string | null; count: number }[] | null;
  closed: { revision: string; stage: CommercialStage; result: number }[];
};

export function commercialStageProgress(
  stage: CommercialStage, source: CommercialStageReport | undefined,
  goal: CommercialGoalRevision | undefined, target: CommercialGoalTarget,
  brand: string, teamId: string, sellerId: string,
) {
  if (source?.state === 'future') return { count: null, percent: null, status: 'Período futuro' };
  if (source?.state === 'closed') {
    const narrowed = (target.kind === 'official_brand' && (teamId || sellerId)) || (target.kind === 'ideal_team' && sellerId);
    const frozen = !narrowed && source.closed.find(row => row.revision === goal?.id && row.stage === stage);
    return frozen && goal
      ? { count: frozen.result, percent: goal.value > 0 ? frozen.result * 100 / goal.value : null, status: 'Resultado cerrado' }
      : { count: null, percent: null, status: 'Cierre sin resultado certificado' };
  }
  if (stage !== 'cantadas') return { count: null, percent: null, status: stage === 'presentadas'
    ? 'Sin fuente de envíos fechados' : 'Sin regla de medición confirmada' };
  if (!source?.cantadas) return { count: null, percent: null, status: source?.cantadasError ? 'No se pudo consultar Cantadas' : 'Ingesta no disponible' };

  const count = source.cantadas.filter(row => row.brand === brand
    && (!teamId || row.team_id === teamId)
    && (!sellerId || row.seller_id === sellerId)
    && (target.kind !== 'ideal_team' || row.team_id === target.recipient_id)
    && (target.kind !== 'assigned_seller' || row.seller_id === target.recipient_id))
    .reduce((sum, row) => sum + row.count, 0);
  return { count: count > 0 ? count : null, percent: null, status: 'Cobertura sin certificar' };
}