import type { ApiRequest, ApiResponse } from './lib/http';
import { getOperationalRole, verifySupabaseAccessToken } from './session';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });
  if (req.body !== undefined) return res.status(400).json({ error: 'empty_request_required' });

  const identity = await verifySupabaseAccessToken(req);
  if (!identity) return res.status(401).json({ error: 'unauthorized' });
  const role = await getOperationalRole(identity.id);
  if (role !== 'admin' && role !== 'direccion') return res.status(403).json({ error: 'forbidden' });

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return res.status(502).json({ error: 'gateway_unavailable' });
  const authorization = req.headers?.authorization;
  try {
    const upstream = await fetch(new URL('/functions/v1/sync-app-control-sales', url), {
      method: 'POST',
      headers: { authorization: String(Array.isArray(authorization) ? authorization[0] : authorization), apikey: key },
      redirect: 'manual',
    });
    const result = await upstream.json().catch(() => null);
    if (upstream.status === 503 && result?.error === 'ingestion_disabled') {
      return res.status(503).json({ error: 'ingestion_disabled' });
    }
    return res.status(502).json({ error: 'unexpected_gateway_response', gatewayStatus: upstream.status });
  } catch {
    return res.status(502).json({ error: 'gateway_unavailable' });
  }
}
