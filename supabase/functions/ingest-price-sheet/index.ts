import { Pool } from 'pg';
import { receivePriceSheet } from '../../../api/price-sheet-receiver.ts';

const probeOnly = Deno.env.get('LISTAS_PROBE_ONLY') === 'true';
const connection = probeOnly ? undefined : Deno.env.get('LISTAS_DB_URL');
const secret = Deno.env.get('LISTAS_INGEST_SECRET');
const autoAdminId = Deno.env.get('LISTAS_AUTO_ADMIN_ID');
const sourceId = Deno.env.get('LISTAS_SHEET_ID');

function createPool(value: string) {
  const url = new URL(value);
  const local = ['127.0.0.1','localhost','[::1]'].includes(url.hostname);
  // Ignore URL SSL overrides so a remote DSN cannot disable certificate checks.
  for (const key of [...url.searchParams.keys()]) {
    if (key.startsWith('ssl')) url.searchParams.delete(key);
  }
  return new Pool({
    connectionString:url.toString(), ssl:local ? false : {rejectUnauthorized:true},
    max:1, connectionTimeoutMillis:5000, idleTimeoutMillis:10000,
  }).on('error',() => console.error('Listas: se cerró una conexión inactiva.'));
}

const pool = connection && secret && secret.length >= 32 && sourceId ? createPool(connection) : null;

Deno.serve(async request => {
  try {
    if (!pool && !probeOnly) return new Response(null,{status:503});
    return await receivePriceSheet(request,pool ? () => pool.connect() : null,secret,sourceId,autoAdminId);
  } catch {
    return new Response(null,{status:503,headers:{'cache-control':'no-store'}});
  }
});
