/** Only an explicitly declared complete calendar month enters official history. */
export function officialFoxMonth(mode: unknown, periodStart: string, periodEnd: string): string | null {
  if (mode == null || mode === 'custom') return null;
  if (mode !== 'official_month') throw new Error('Modo de reporte Fox inválido.');
  const match = /^(\d{4})-(\d{2})-01$/.exec(periodStart);
  if (!match) throw new Error('El período oficial debe abarcar un mes completo.');
  const year = Number(match[1]), month = Number(match[2]);
  if (year < 1900 || month < 1 || month > 12) throw new Error('El período oficial debe abarcar un mes completo.');
  const last = String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, '0');
  if (periodEnd !== `${match[1]}-${match[2]}-${last}`) throw new Error('El período oficial debe abarcar un mes completo.');
  return periodStart;
}

export type FoxHistoryProfile = {role:string; staff_member_id:string | null};
/** Captured hierarchy, never the structure of another team or a global fallback. */
export function foxHistoryScope(profile: FoxHistoryProfile): {sql:string; params:string[]} | null {
  if (profile.role === 'admin' || profile.role === 'direccion') return {sql:'true',params:[]};
  if (profile.role === 'gerente' && profile.staff_member_id) return {sql:'h.manager_staff_id = $1',params:[profile.staff_member_id]};
  if (profile.role === 'supervisor' && profile.staff_member_id) return {sql:'h.supervisor_staff_id = $1',params:[profile.staff_member_id]};
  return null;
}
