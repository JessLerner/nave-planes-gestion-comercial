import { parseSale, type SheetRow } from './sales-utils.ts';

export const source = 'app_control_operaciones:id_ventas';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function readExport(url: string, token: string, send = fetch) {
  const endpoint = new URL(url);
  if (endpoint.origin !== 'https://script.google.com' || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || !/^\/macros\/s\/[\w-]+\/exec$/.test(endpoint.pathname)) throw Error('invalid_endpoint');
  const options = { redirect: 'manual' as const, signal: AbortSignal.timeout(30000) };
  let response = await send(endpoint, { ...options, method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({action:'exportIdVentas', token}) });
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
  if (payload?.status !== 'success' || !Array.isArray(rows) || rows.length > 5000 ||
      !rows.every(r => r && typeof r === 'object' && !Array.isArray(r) && Object.hasOwn(r,'ID Venta')) ||
      !Array.isArray(legacy) || legacy.length !== rows.filter(r => r['ID Venta'] === null).length ||
      !legacy.every((n,i) => Number.isSafeInteger(n) && n >= 2 && (!i || n > legacy[i-1]))) throw Error('invalid_contract');
  return { rows: rows as SheetRow[], legacy: legacy as number[] };
}

export function prepare(rows: SheetRow[], legacy: number[]) {
  const ids = new Map<string, number>();
  const subscriptions = new Map<string, number>();
  for (const row of rows) {
    for (const [field, counts] of [['ID Venta',ids],['N° Suscripción',subscriptions]] as const) {
      const value = String(row[field] ?? '').trim().toLowerCase();
      if (value) counts.set(value,(counts.get(value) || 0)+1);
    }
  }
  let historical = 0;
  return rows.map(row => {
    const id = String(row['ID Venta'] ?? '').trim().toLowerCase();
    if (row['ID Venta'] === null) return {code:'historical_missing_id', sheetRow:legacy[historical++]};
    if (!uuid.test(id)) return {code:'invalid_external_id'};
    if (ids.get(id)! > 1) return {id,code:'ambiguous_id'};
    if ((subscriptions.get(String(row['N° Suscripción'] ?? '').trim().toLowerCase()) || 0) > 1) return {id,code:'ambiguous_subscription'};
    if (String(row['N° Suscripción'] ?? '').trim().length > 160) return {id,code:'invalid_sale'};
    const parsed = parseSale(row);
    if (!parsed.sale) return {id,code:parsed.issue!.code};
    const sale = parsed.sale;
    return {id,sale};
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
