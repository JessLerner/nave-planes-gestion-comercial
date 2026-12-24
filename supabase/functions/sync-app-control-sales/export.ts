import { parseSale, text, valueFor, type SheetRow, type ParsedSale } from './sales-utils.ts';

export const source = 'app_control_operaciones:id_ventas';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

async function readExportPage(url: string, token: string, send: typeof fetch, action: string, offset?: number, snapshot?: string) {
  const endpoint = new URL(url);
  if (endpoint.origin !== 'https://script.google.com' || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || !/^\/macros\/s\/[\w-]+\/exec$/.test(endpoint.pathname)) throw Error('invalid_endpoint');
  const options = { redirect: 'manual' as const, signal: AbortSignal.timeout(30000) };
  let response = await send(endpoint, { ...options, method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({action, token, offset, snapshot}) });
  if ([302,303].includes(response.status)) {
    const redirect = new URL(response.headers.get('location') || '', endpoint);
    if (redirect.origin !== 'https://script.googleusercontent.com' || redirect.username || redirect.password) throw Error('invalid_redirect');
    response = await send(redirect, options);
  }
  if ([401,403].includes(response.status)) throw Error('producer_auth');
  if (!response.ok) throw Error('producer_http');
  const payload = await response.json().catch(() => { throw Error('invalid_contract'); });
  if (payload?.status === 'error') throw Error(payload.message === 'Error: Acceso denegado.' ? 'producer_auth' : 'producer_error');
  const rows = payload?.data?.idVentas;
  const legacy = payload?.data?.filasSinId;
  if (action === 'exportCantadas' && payload?.data?.version !== 1) throw Error('invalid_contract');
  if (payload?.status !== 'success' || !Array.isArray(rows) || rows.length > 5000 ||
      !rows.every(r => r && typeof r === 'object' && !Array.isArray(r) && Object.hasOwn(r,'ID Venta')) ||
      !Array.isArray(legacy) || legacy.length !== rows.filter(r => r['ID Venta'] === null).length ||
      !legacy.every((n,i) => Number.isSafeInteger(n) && n >= 2 && (!i || n > legacy[i-1]))) throw Error('invalid_contract');
  if (action === 'exportCantadas' && !rows.every(row => {
    const snapshots = row['OP Cantadas'];
    return snapshots && /^[0-9a-f]{64}$/.test(snapshots.revision) &&
      snapshots.fields && typeof snapshots.fields === 'object' && !Array.isArray(snapshots.fields) &&
      Object.values(snapshots.fields).every(value => value === null || typeof value === 'string') &&
      snapshots.rawFields && typeof snapshots.rawFields === 'object' && !Array.isArray(snapshots.rawFields) &&
      Object.values(snapshots.rawFields).every(value => value === null || ['string','number','boolean'].includes(typeof value)) &&
      (snapshots.dni === null || typeof snapshots.dni === 'string') &&
      Number.isSafeInteger(row['Fila de origen']) && row['Fila de origen'] >= 2;
  })) throw Error('invalid_contract');
  return { rows: rows as SheetRow[], legacy: legacy as number[], next: payload.data.next as unknown,
    snapshot: payload.data.snapshot as unknown, total: payload.data.total as unknown };
}

export async function readExport(url: string, token: string, send = fetch, action = 'exportIdVentas') {
  if (action !== 'exportCantadas') {
    const { rows, legacy } = await readExportPage(url, token, send, action);
    return { rows, legacy };
  }
  const rows: SheetRow[] = [];
  const legacy: number[] = [];
  let snapshot: string | undefined;
  let total: number | undefined;
  for (;;) {
    const page = await readExportPage(url, token, send, action, rows.length, snapshot);
    if (typeof page.snapshot !== 'string' || !/^[0-9a-f]{64}$/.test(page.snapshot) ||
        typeof page.total !== 'number' || !Number.isSafeInteger(page.total) || page.total < 0 ||
        (snapshot !== undefined && (snapshot !== page.snapshot || total !== page.total))) throw Error('invalid_contract');
    snapshot = page.snapshot;
    total = page.total;
    rows.push(...page.rows);
    legacy.push(...page.legacy);
    if (rows.length > total) throw Error('invalid_contract');
    if (page.next === null) {
      if (rows.length !== total) throw Error('invalid_contract');
      return { rows, legacy };
    }
    if (!page.rows.length || page.next !== rows.length || rows.length >= total) throw Error('invalid_contract');
  }
}

type PreparedEntry =
  | { id: string; sale: ParsedSale; sheetRow?: number; code?: never }
  | { id?: string; code: string; sheetRow?: number; sale?: never };

export function prepare(rows: SheetRow[], legacy: number[]): PreparedEntry[] {
  const ids = new Map<string, number>();
  // Compare the whole source, including historical rows outside the requested batch.
  // Names disambiguate a shared number. Only the source UUID identifies an update.
  const subscriptions = new Map<string, Map<string, number>>();
  const indexed = rows.map(row => {
    const id = String(row['ID Venta'] ?? '').trim().toLowerCase();
    if (id) ids.set(id, (ids.get(id) ?? 0) + 1);
    const rawSubscription = String(valueFor(row, 'N° Suscripción', 'Nº Suscripción', 'Numero Suscripcion') ?? '').trim();
    const sx = rawSubscription.toLowerCase();
    const client = (text(valueFor(row, 'Cliente'), 240) ?? '').normalize('NFC').toLowerCase().replace(/\s+/gu, ' ');
    if (sx) {
      const clients = subscriptions.get(sx) ?? new Map<string, number>();
      clients.set(client, (clients.get(client) ?? 0) + 1);
      subscriptions.set(sx, clients);
    }
    return { row, id, sx, client, invalidSubscription: rawSubscription.length > 160 };
  });
  let historical = 0;
  return indexed.map(({ row, id, sx, client, invalidSubscription }) => {
    if (row['ID Venta'] === null) return {code:'historical_missing_id', sheetRow:legacy[historical++]};
    const sheetRow = typeof row['Fila de origen'] === 'number' ? row['Fila de origen'] : undefined;
    const issue = (code: string, validId = id) => ({
      ...(validId ? { id: validId } : {}), code, ...(sheetRow ? { sheetRow } : {}),
    });
    if (!uuid.test(id)) return issue('invalid_external_id', '');
    if (ids.get(id)! > 1) return issue('ambiguous_id');
    if (invalidSubscription) return issue('invalid_sale');
    const clients = subscriptions.get(sx);
    if (clients && ((clients.get(client) ?? 0) > 1 || (clients.size > 1 && clients.has('')))) {
      return issue('ambiguous_subscription');
    }
    const parsed = parseSale(row);
    if (!parsed.sale) return issue(parsed.issue!.code);
    const sale = parsed.sale;
    return {id,sale,...(sheetRow ? {sheetRow} : {})};
  });
}

export function parseSaleIds(saleIds: unknown): ReadonlySet<string> {
  if (!Array.isArray(saleIds) || saleIds.length < 1 || saleIds.length > 5000 ||
      !saleIds.every(id => typeof id === 'string' && uuid.test(id))) throw Error('invalid_sale_batch');
  const wanted = new Set<string>(saleIds.map(id => id.toLowerCase()));
  if (wanted.size !== saleIds.length) throw Error('invalid_sale_batch');
  return wanted;
}

export function selectSaleBatch(entries: ReturnType<typeof prepare>, wanted: ReadonlySet<string>) {
  const batch = entries.filter(entry => entry.id && wanted.has(entry.id));
  if (batch.length !== wanted.size || batch.some(entry => !entry.sale)) throw Error('invalid_sale_batch');
  return batch;
}
