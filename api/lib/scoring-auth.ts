import type { ApiRequest } from './http';

export async function checkScoringSession(req: ApiRequest): Promise<
  { status: 200; id: string } | { status: 401 | 403 | 503 }
> {
  const raw = req.headers?.authorization;
  const token = Array.isArray(raw) ? raw[0] : raw;
  if (!token?.startsWith('Bearer ')) return { status: 401 };
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return { status: 503 };
  try {
    const response = await fetch(`${url}/auth/v1/user`, {
      headers: { Authorization: token, apikey: key },
      redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(5000),
    });
    if (response.status === 401 || response.status === 403) return { status: response.status };
    if (response.status !== 200) return { status: 503 };
    const user = await response.json() as { id?: unknown };
    if (typeof user?.id !== 'string' || !user.id.trim()) return { status: 503 };
    return { status: 200, id: user.id };
  } catch {
    return { status: 503 };
  }
}
