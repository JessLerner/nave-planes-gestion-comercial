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
};
export type CommercialGoalsReport = {
  periods: { id: string; start: string; end: string; open: boolean }[];
  periodId: string | null;
  targets: CommercialGoalTarget[];
  history: CommercialGoalRevision[];
};
