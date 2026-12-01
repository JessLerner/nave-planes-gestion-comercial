export const normalizePlanIdentity = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toUpperCase();

export function isCircularDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function extractCircularDate(text: string): string | null {
  const dates = new Set<string>();
  for (const match of text.matchAll(/(?:FECHA\s+DE\s+EMISI[ÓO]N\s*:?\s*|\b(?:ARGENTINA|BUENOS AIRES)\s*,?\s*)(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/gi)) {
    const date = [match[3], match[2].padStart(2, '0'), match[1].padStart(2, '0')].join('-');
    if (isCircularDate(date)) dates.add(date);
  }
  const months = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  for (const match of text.matchAll(/(?:FECHA\s+DE\s+EMISI[ÓO]N\s*:?\s*|\b(?:ARGENTINA|BUENOS AIRES)\s*,?\s*)(\d{1,2})\s+DE\s+([a-z]+)\s+DE[L]?\s+(\d{4})/gi)) {
    const month = months.indexOf(match[2].toLowerCase()) + 1;
    const date = [match[3], String(month).padStart(2, '0'), match[1].padStart(2, '0')].join('-');
    if (isCircularDate(date)) dates.add(date);
  }
  return dates.size === 1 ? [...dates][0] : null;
}

export function parseArgentineAmount(value: string): number | null {
  const amount = value.trim().replace(/^\$\s*/, '');
  if (!/^(?:\d+|\d{1,3}(?:[.\s]\d{3})+)(?:,\d{1,2})?$/.test(amount)) return null;
  const parsed = Number(amount.replace(/[.\s]/g, '').replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

export function splitOfficialInstallment(total: number, stamp: number, includesStamp: boolean) {
  if (!Number.isFinite(total) || !Number.isFinite(stamp) || total < 0 || stamp < 0 || (includesStamp && stamp > total)) {
    throw new Error('Revisá el sellado y el importe oficial del tramo.');
  }
  return { quotaValue: includesStamp ? Math.round((total - stamp) * 100) / 100 : total, stampValue: stamp };
}

type Source = { issuedOn: string; documentId: string };
export type CircularFieldHistory = Record<string, Array<Source & { value: unknown }>>;

function sameValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => sameValue(value, right[index]));
  }
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    const a = Object.entries(left);
    const b = right as Record<string, unknown>;
    return a.length === Object.keys(b).length && a.every(([key, value]) => Object.hasOwn(b, key) && sameValue(value, b[key]));
  }
  return left === right;
}

export function applyCircularFields<T extends object>(current: T, previous: CircularFieldHistory, patch: Partial<T>, source: Source, identity?: string) {
  if (!isCircularDate(source.issuedOn) || !source.documentId) throw new Error('Revisá la fecha de emisión y la fuente de la circular.');
  const data = { ...current };
  const history = { ...previous };
  const changed: string[] = [];
  for (const field of Object.keys(patch) as Array<Extract<keyof T, string>>) {
    const value = patch[field];
    if (value === undefined) continue;
    const entries = history[field] || [];
    const equalDate = entries.filter(entry => entry.issuedOn === source.issuedOn);
    if (equalDate.some(entry => !sameValue(entry.value, value))) {
      throw new Error('Hay un conflicto a igual fecha en ' + field + (identity ? ' del plan ' + identity : '') + '. Revisá ambas circulares.');
    }
    if (!equalDate.some(entry => entry.documentId === source.documentId)) {
      history[field] = [...entries, { ...source, value }].sort((a, b) => a.issuedOn.localeCompare(b.issuedOn));
    }
    const latest = entries.at(-1);
    if ((!latest || source.issuedOn > latest.issuedOn) && !sameValue(current[field], value)) {
      data[field] = value;
      changed.push(field);
    }
  }
  return { data, history, changed };
}


export type CircularSegment = { from: number; to: number; quotaValue: number; stampValue?: number };

export function segmentFields(segments: CircularSegment[]) {
  const fields: Record<string, CircularSegment> = {};
  for (const segment of segments) {
    for (let cuota = Math.max(2, segment.from); cuota <= segment.to; cuota++) {
      const key = 'cuota:' + cuota;
      if (fields[key]) throw new Error('La circular contiene tramos superpuestos.');
      fields[key] = segment;
    }
  }
  return fields;
}

export function reviewedSegments(fields: Record<string, unknown>, totalInstallments: number) {
  const segments: CircularSegment[] = [];
  let origin: CircularSegment | undefined;
  for (let cuota = 2; cuota <= totalInstallments; cuota++) {
    const source = fields['cuota:' + cuota] as CircularSegment | undefined;
    if (!source) throw new Error('Faltan importes oficiales para completar los tramos del plan.');
    if (origin && sameValue(source, origin)) segments[segments.length - 1].to = cuota;
    else segments.push({ ...source, from: cuota, to: cuota });
    origin = source;
  }
  return segments;
}
