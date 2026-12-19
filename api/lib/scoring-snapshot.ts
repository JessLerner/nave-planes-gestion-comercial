import { createHash, timingSafeEqual } from 'node:crypto';

const snapshotKey = 'scoring:latest';
const brands = new Set(['fiat', 'jeep', 'leapmotor', 'renault', 'peugeot', 'citroën']);
const detailFields = new Set([
  'FECHA', 'Nº', 'FCA', 'STELLANTIS', 'RASA', 'CISA', 'DOC', 'DOCU', 'DÉBITO', 'DEBITO',
  'PAGO', 'DEBE', 'MODELO', 'CLIENTE', 'VENDEDOR', 'SUPERVISOR', 'ADM', 'VIDEOLLAMADA',
  'SELFIE DNI', 'MOTIVO RECHAZO 1', 'MOTIVO RECHAZO 2', 'MOTIVO APROBADO', 'MOTIVO ANULADO',
  'COMENTARIOS', 'COMENTARIO', 'SCORING OK',
]);

export type ScoringSnapshotStore = {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
};

export async function readScoringSnapshot(store: ScoringSnapshotStore) {
  const raw = await store.get(snapshotKey);
  if (raw) {
    const snapshot = JSON.parse(raw);
    const age = Date.now() - Date.parse(snapshot.refreshed_at);
    if (age >= 0 && age < 15 * 60_000) return {
      rows: snapshot.rows, refreshed_at: snapshot.refreshed_at,
      status: age < 7 * 60_000 ? 'available' : 'stale',
    };
  }
  return { rows: [], status: 'unavailable' };
}

export async function acceptScoringSnapshot(request: Request, store?: ScoringSnapshotStore, verifier?: string) {
  if (!store || !verifier || !/^[a-f0-9]{64}$/.test(verifier)) return new Response(null, { status: 503 });
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  const token = request.headers.get('authorization')?.match(/^Bearer (\S{32,256})$/)?.[1];
  if (!token || !timingSafeEqual(createHash('sha256').update(token).digest(), Buffer.from(verifier, 'hex'))) {
    return new Response(null, { status: 401 });
  }
  if (!request.headers.get('content-type')?.startsWith('application/json')) return new Response(null, { status: 415 });
  const body = await request.text();
  if (Buffer.byteLength(body) > 2_000_000) return new Response(null, { status: 413 });
  let input;
  try { input = JSON.parse(body); } catch { return new Response(null, { status: 400 }); }
  const timestamp = Date.parse(input?.refreshed_at);
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() - timestamp) > 120_000 ||
      !Array.isArray(input?.sources) || input.sources.length !== brands.size ||
      new Set(input.sources).size !== brands.size || !input.sources.every((brand: string) => brands.has(brand)) ||
      !Array.isArray(input.rows) || input.rows.length > 10_000) return new Response(null, { status: 422 });
  const rows = [];
  for (const row of input.rows) {
    if (!row || !brands.has(row.brand) || typeof row.id !== 'string' || !/^[a-zë]+:\d+:\d+$/u.test(row.id) ||
        !row.id.startsWith(row.brand + ':') || typeof row.period !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.period) ||
        typeof row.subscription_number !== 'string' || !row.subscription_number.trim() || row.subscription_number.length > 160 ||
        typeof row.observed_category !== 'string' || row.observed_category.length > 250) return new Response(null, { status: 422 });
    const { id, brand, period, subscription_number, observed_category } = row;
    const details: Record<string, string> = {};
    if (row.details !== undefined) {
      if (!row.details || typeof row.details !== 'object' || Array.isArray(row.details)) return new Response(null, { status: 422 });
      for (const [name, value] of Object.entries(row.details)) {
        if (!detailFields.has(name) || typeof value !== 'string' || value.length > 10000) return new Response(null, { status: 422 });
        details[name] = value.replace(/https?:\/\/\S+/gi, '[enlace privado]');
      }
    }
    rows.push({ id, brand, period, subscription_number, observed_category, details });
  }
  if (new Set(rows.map(row => row.id)).size !== rows.length) return new Response(null, { status: 422 });
  const previous = await store.get(snapshotKey);
  if (previous && Date.parse(JSON.parse(previous).refreshed_at) >= timestamp) return new Response(null, { status: 409 });
  await store.put(snapshotKey, JSON.stringify({ refreshed_at: new Date(timestamp).toISOString(), rows }), { expirationTtl: 900 });
  return new Response(null, { status: 204 });
}
