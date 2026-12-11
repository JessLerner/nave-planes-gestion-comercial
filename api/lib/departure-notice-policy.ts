export type DepartureStaffCondition = {
  legajo: string | null;
  is_coaching: boolean | null;
  is_freelance: boolean | null;
  administrative_status: string | null;
};

/** The UUID identifies a person; only the separate legajo field is a labour number. */
export function departureNoticeRequirement(staff: DepartureStaffCondition): 'telegram' | 'none' | 'review' {
  const hasLegajo = Boolean(staff.legajo?.trim());
  const noContract = staff.is_coaching === true || staff.is_freelance === true || staff.administrative_status === 'coaching';
  if (hasLegajo && noContract) return 'review';
  return hasLegajo ? 'telegram' : 'none';
}

export function departureNoticeSendError(staff: DepartureStaffCondition, hasStoredDocument: boolean): string | null {
  const requirement = departureNoticeRequirement(staff);
  if (requirement === 'review') return 'La condición y el número de legajo son contradictorios. Solicitá una revisión a RRHH.';
  if (requirement === 'telegram' && !hasStoredDocument) return 'Adjuntá el telegrama de renuncia o despido antes de enviar el aviso.';
  return null;
}
