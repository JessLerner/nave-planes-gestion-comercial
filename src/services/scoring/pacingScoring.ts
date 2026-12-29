import type { ScoringSourceRow } from '../../types';

function normalize(value?: string) {
  return (value ?? '').normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim().replace(/\s+/g, ' ').toUpperCase();
}

export function scoringStateGroup(value?: string) {
  return normalize(value).replace(/^(ANULAD|APROBAD|RECHAZAD|VENCID)A$/, '$1O');
}

export function pacingScoring(rows: readonly ScoringSourceRow[], month: string, teams: ReadonlySet<string>) {
  const groups = new Map<string, ScoringSourceRow[]>();
  const issues: { row: ScoringSourceRow; reason: string }[] = [];
  for (const row of rows) {
    if (row.period !== month) continue;
    if (!row.teamId || row.unlinked) {
      issues.push({ row, reason: 'Sin equipo asociado en Scoring' });
      continue;
    }
    if (!teams.has(row.teamId)) continue;
    const brand = normalize(row.brand);
    const sx = normalize(row.subscription_number);
    if (!brand || !sx) {
      issues.push({ row, reason: 'Marca o SX faltante' });
      continue;
    }
    const key = JSON.stringify([brand, sx]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  let approved = 0;
  let rejected = 0;
  let duplicates = 0;
  for (const group of groups.values()) {
    const states = new Set(group.map(row => scoringStateGroup(row.observed_category)));
    if (states.size !== 1 || states.has('') || new Set(group.map(row => row.teamId)).size !== 1) {
      for (const row of group) issues.push({ row, reason: 'Estado o equipo sin resolución inequívoca' });
      continue;
    }
    duplicates += group.length - 1;
    if (states.has('APROBADO')) approved++;
    if (states.has('RECHAZADO')) rejected++;
  }
  return { approved, rejected, issues, duplicates, hasRows: groups.size > 0 || issues.length > 0 };
}
