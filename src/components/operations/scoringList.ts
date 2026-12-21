import type { ScoringSourceRow } from '../../types';

const months = 'ene feb mar abr may jun jul ago sep oct nov dic'.split(' ');
const names = new Intl.Collator('es-AR', { sensitivity: 'base', numeric: true });

export function scoringDay(row: ScoringSourceRow) {
  const value = (row.details?.FECHA || row.scoring_date || '').trim().toLowerCase();
  const iso = /^(\d{4})-(\d\d)-(\d\d)(?:[T ].*)?$/.exec(value);
  const local = /^(\d{1,2})[-/. ]+([a-z]+|\d{1,2})(?:[-/. ]+(\d{4}|\d{2}))?\.?(?:\s+\d{1,2}:\d{2}.*)?$/.exec(value);
  if (!iso && !local) return '';
  const day = Number(iso?.[3] ?? local?.[1]);
  const monthText = iso?.[2] ?? local?.[2] ?? '';
  const month = Number(monthText) || months.indexOf(monthText.slice(0, 3)) + 1;
  const yearText = iso?.[1] ?? local?.[3] ?? row.period?.slice(0,4);
  if (!yearText) return '';
  const year = Number(yearText.length === 2 ? '20' + yearText : yearText);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    ? date.toISOString().slice(0,10) : '';
}

export function scoringList(rows: ScoringSourceRow[], order: string, from: string, to: string) {
  const byName = order === 'az' || order === 'za';
  const direction = order === 'za' || order === 'recent' ? -1 : 1;
  return rows.map(row => ({row, day: scoringDay(row)}))
    .filter(({day}) => !(from || to) || (day && (!from || day >= from) && (!to || day <= to)))
    .map(({row,day}) => ({row, key: byName ? row.details?.CLIENTE?.trim() || '' : day}))
    .sort((a,b) => !a.key || !b.key ? Number(!!b.key) - Number(!!a.key)
      : direction * names.compare(a.key,b.key))
    .map(item => item.row);
}
