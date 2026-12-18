export function argentinaDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('-');
}

export function commercialMonthBounds(month: string) {
  if (!/^(20\d{2})-(0[1-9]|1[0-2])$/.test(month)) return null;
  const [year, value] = month.split('-').map(Number);
  const days = new Date(Date.UTC(year, value, 0)).getUTCDate();
  return { start: `${month}-01`, end: `${month}-${days}` };
}

export type ConfiguredCommercialPeriod = { id?: string; start: string; end: string; target: number };

export function resolveCommercialPeriod(
  month: string, today: string,
  configured: ConfiguredCommercialPeriod[], selection?: string,
) {
  const bounds = commercialMonthBounds(month);
  if (!bounds) throw new Error('Mes inválido.');
  const official = selectCommercialPeriod(month, today, configured, selection);
  return {
    start: official?.start ?? bounds.start,
    end: official?.end ?? bounds.end,
    target: official?.target ?? null,
    open: Boolean(official && official.start <= today && today <= official.end),
  };
}

export function selectCommercialPeriod<T extends { id?: string; start: string; end: string }>(
  month: string, today: string, configured: T[], selection?: string,
) {
  const currentMonth = month === today.slice(0, 7);
  const active = configured.filter(period => period.start <= today && today <= period.end);
  return selection
    ? configured.find(period => period.id === selection)
    : currentMonth
      ? (active.length === 1 ? active[0] : undefined)
      : (configured.length === 1 ? configured[0] : undefined);
}
