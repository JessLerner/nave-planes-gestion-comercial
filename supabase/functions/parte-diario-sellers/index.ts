// Read-only export for the Administration General review. Never return client or payment fields.
import { readExport } from '../sync-app-control-sales/export.ts';
import { parseDate, text } from '../sync-app-control-sales/sales-utils.ts';

const json = (status: number, body: object) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

Deno.serve(async request => {
  if (request.method !== 'GET') return json(405, {error:'method_not_allowed'});
  const authorization = request.headers.get('authorization') ?? '';
  if (!/^Bearer [^\s]+$/i.test(authorization)) return json(401, {error:'unauthorized'});
  const base = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_ANON_KEY');
  if (!base || !key) return json(503, {error:'auth_unavailable'});
  try {
    const headers = { apikey: key, authorization };
    const result = await fetch(new URL('/auth/v1/user', base), {headers, redirect:'error'});
    if (!result.ok) return json(401, {error:'unauthorized'});
    const user = await result.json();
    if (!user.id || user.is_anonymous || user.role !== 'authenticated') return json(403, {error:'forbidden'});
    const role = await fetch(new URL('/rest/v1/rpc/current_app_role', base), {
      method:'POST', headers:{...headers,'Content-Type':'application/json'}, body:'{}', redirect:'error',
    });
    if (!role.ok || await role.json() !== 'admin') return json(403, {error:'forbidden'});
    const endpoint = Deno.env.get('APP_CONTROL_VENTAS_URL');
    const token = Deno.env.get('NAVE_VENTAS_EXPORT_TOKEN');
    if (!endpoint || !token) return json(503, {error:'export_unavailable'});
    const {rows} = await readExport(endpoint, token);
    const records = [];
    let skipped = 0;
    const seen = new Set<string>();
    for (const row of rows) {
      if (!row.Fecha && !row.Vendedor && !row['ID Venta']) continue;
      const date = parseDate(row.Fecha);
      const alias = text(row.Vendedor);
      const id = text(row['ID Venta'], 36)?.toLowerCase();
      if (!date || !alias || !id || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) {
        skipped++;
        continue;
      }
      if (seen.has(id)) return json(409,{error:'ambiguous_identity'});
      seen.add(id);
      records.push({id, date, alias, team:text(row['Equipo de Venta']) ?? ''});
    }
    return json(200,{records,skipped});
  } catch {
    return json(502,{error:'source_unavailable'});
  }
});
