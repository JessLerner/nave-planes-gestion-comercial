import { createSign } from 'node:crypto';

const brands = ['fiat', 'jeep', 'leapmotor', 'renault', 'peugeot', 'citroën'];
type Source = { brand: string; id: string; tabs: { sheetId: number; period: string }[] };
class ScoringAccessDenied extends Error {}

async function googleJson(url: string, init: RequestInit = {}) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(5000) });
  if (response.status === 401 || response.status === 403 || (init.method === 'POST' && response.status === 400)) {
    throw new ScoringAccessDenied('Scoring access denied');
  }
  if (!response.ok) throw new Error('Scoring source unavailable');
  return response.json();
}

async function readToken() {
  const email = process.env.SCORING_GOOGLE_EMAIL;
  const key = process.env.SCORING_GOOGLE_KEY;
  if (!email || !key) throw new Error('Scoring credentials unavailable');
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const aud = 'https://oauth2.googleapis.com/token';
  const assertion = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({
    iss: email, aud, iat: now, exp: now + 600, scope: 'https://www.googleapis.com/auth/spreadsheets.readonly',
  });
  const signature = createSign('RSA-SHA256').update(assertion).sign(key.replace(/\\n/g, '\n'), 'base64url');
  const grant = await googleJson(aud, {
    method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: assertion + '.' + signature }),
  });
  if (typeof grant.access_token !== 'string') throw new Error('Scoring token unavailable');
  return grant.access_token;
}

export function scoringRows(brand: string, period: string, sheetId: number, values: string[][]) {
  const headers = (values[0] ?? []).map(value => value.trim().toUpperCase());
  const sx = headers.indexOf('SX');
  const state = headers.indexOf('ESTADO');
  if (sx < 0 || state < 0 || sx !== headers.lastIndexOf('SX') || state !== headers.lastIndexOf('ESTADO')) {
    throw new Error('Scoring headers invalid');
  }
  return values.slice(1).flatMap((row, index) => {
    const subscription = (row[sx] ?? '').trim();
    return subscription ? [{
      id: [brand, sheetId, index + 2].join(':'), brand, subscription_number: subscription,
      observed_category: row[state] ?? '', period,
    }] : [];
  });
}

async function fetchScoringSheets(raw: string) {
  const sources = JSON.parse(raw) as Source[];
  if (!Array.isArray(sources) || sources.length !== brands.length || new Set(sources.map(source => source.id)).size !== brands.length
    || !brands.every(brand => sources.filter(source => source.brand === brand).length === 1)
    || sources.some(source => !/^[\w-]+$/.test(source.id) || !Array.isArray(source.tabs) || !source.tabs.length
      || new Set(source.tabs.map(tab => tab.sheetId)).size !== source.tabs.length
      || source.tabs.some(tab => !Number.isSafeInteger(tab.sheetId) || tab.sheetId < 0 || !/^\d{4}-(0[1-9]|1[0-2])$/.test(tab.period)))) {
    throw new Error('Invalid Scoring sources');
  }
  const headers = { Authorization: 'Bearer ' + await readToken() };
  const list = await Promise.all(sources.map(async source => {
    const url = 'https://sheets.googleapis.com/v4/spreadsheets/' + source.id;
    const metadata = await googleJson(url + '?fields=sheets(properties(sheetId,title,hidden))', { headers });
    return (await Promise.all(source.tabs.map(async tab => {
      const properties = metadata.sheets?.find((sheet: { properties: { sheetId: number } }) => sheet.properties.sheetId === tab.sheetId)?.properties;
      if (!properties || properties.hidden) throw new Error('Scoring tab unavailable');
      const title = "'" + properties.title.replace(/'/g, "''") + "'";
      // Inspect the header, then fetch only SX and ESTADO.
      const read = (range: string) => googleJson(url + '/values/' + encodeURIComponent(title + '!' + range), { headers });
      const heading = (await read('1:1')).values?.[0] ?? [];
      scoringRows(source.brand, tab.period, tab.sheetId, [heading]);
      const column = (header: string) => {
        let index = heading.findIndex((value: string) => value.trim().toUpperCase() === header) + 1;
        let result = '';
        while (index) { index--; result = String.fromCharCode(65 + index % 26) + result; index = Math.floor(index / 26); }
        return result;
      };
      const sx = column('SX');
      const state = column('ESTADO');
      const [subscriptions, states] = await Promise.all([read(sx + '2:' + sx), read(state + '2:' + state)]);
      return scoringRows(source.brand, tab.period, tab.sheetId, [['SX', 'ESTADO'],
        ...(subscriptions.values ?? []).map((value: string[], index: number) => [value[0] ?? '', states.values?.[index]?.[0] ?? ''])]);
    }))).flat();
  }));
  return list.flat();
}

type Snapshot = { rows: Awaited<ReturnType<typeof fetchScoringSheets>>; refreshed_at: string };
let cache: { config: string; email: string; key: string; latest?: Snapshot; pending?: Promise<Snapshot> } | undefined;

export async function readScoringSheets() {
  const config = process.env.SCORING_SHEETS_CONFIG;
  const email = process.env.SCORING_GOOGLE_EMAIL;
  const key = process.env.SCORING_GOOGLE_KEY;
  if (!config || !email || !key) {
    cache = undefined;
    return { rows: [], status: 'unconfigured' as const };
  }
  if (!cache || cache.config !== config || cache.email !== email || cache.key !== key) cache = { config, email, key };
  const entry = cache;
  entry.pending ??= fetchScoringSheets(config)
    .then(rows => entry.latest = { rows, refreshed_at: new Date().toISOString() })
    .finally(() => { entry.pending = undefined; });
  try {
    return { ...await entry.pending, status: 'available' as const };
  } catch (error) {
    if (error instanceof ScoringAccessDenied) entry.latest = undefined;
    if (entry.latest && Date.now() - Date.parse(entry.latest.refreshed_at) < 15 * 60_000) {
      return { ...entry.latest, status: 'stale' as const };
    }
    return { rows: [], status: 'unavailable' as const };
  }
}
