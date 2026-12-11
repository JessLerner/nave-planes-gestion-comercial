import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { parseSaleIds, prepare, readExport, selectSaleBatch, source } from './export.ts';

Deno.serve(async request => {
  if (request.method !== 'POST') return Response.json({error:'method_not_allowed'}, {status:405});
  const bearer = /^Bearer ([^\s]+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!bearer) return Response.json({error:'unauthorized'}, {status:401});
  const operatorId = Deno.env.get('NAVE_VENTAS_INGEST_OPERATOR_ID');
  const dbUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  if (!operatorId || !dbUrl || !anonKey) return Response.json({error:'operator_auth_unavailable'}, {status:503});
  const auth = createClient(dbUrl, anonKey, {auth:{persistSession:false, autoRefreshToken:false}});
  const {data:{user},error:authError} = await auth.auth.getUser(bearer);
  if (authError || !user) return Response.json({error:'unauthorized'}, {status:401});
  if (user.id !== operatorId || user.role !== 'authenticated' || user.is_anonymous) {
    return Response.json({error:'forbidden'}, {status:403});
  }
  if (Deno.env.get('NAVE_VENTAS_INGEST_ENABLED') !== 'true') {
    return Response.json({error:'ingestion_disabled'}, {status:503});
  }
  const secret = Deno.env.get('INGEST_SHARED_SECRET');
  if (!secret || request.headers.get('x-ingest-secret') !== secret) return Response.json({error:'unauthorized'}, {status:401});
  let saleIds: ReadonlySet<string>;
  try {
    const scope = await request.json();
    if (!scope || typeof scope !== 'object' || Array.isArray(scope) ||
        Object.keys(scope).length !== 1 || !Object.hasOwn(scope, 'saleIds')) throw Error('invalid_sale_batch');
    saleIds = parseSaleIds(scope.saleIds);
  } catch {
    return Response.json({error:'invalid_sale_batch'}, {status:400});
  }
  const endpoint = Deno.env.get('APP_CONTROL_VENTAS_URL');
  const token = Deno.env.get('NAVE_VENTAS_EXPORT_TOKEN');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!endpoint || !token || !dbUrl || !key) return Response.json({error:'missing_configuration'}, {status:503});
  const db = createClient(dbUrl,key);
  const {data:run,error} = await db.from('source_sync_runs').insert({
    source_key:source,source_sheet:'ID Ventas',imported_by:'sync-app-control-sales',row_count:0,run_status:'running'
  }).select('id').single();
  if (error || !run) return Response.json({error:'run_unavailable'}, {status:500});
  let entries: ReturnType<typeof prepare> = [];
  let failure: string | null = null;
  try {
    const {rows,legacy} = await readExport(endpoint,token);
    entries = selectSaleBatch(prepare(rows,legacy),saleIds);
  } catch (e) {
    const code = e instanceof Error ? e.message : '';
    failure = ['invalid_contract','producer_auth','producer_error','producer_http','invalid_redirect','invalid_endpoint','invalid_sale_batch'].includes(code)
      ? code : 'source_unavailable';
  }
  const finish = (rows: typeof entries, reason: string | null) => db.rpc('finish_app_control_sales',{
    p_run:run.id,p_rows:rows,p_failure:reason
  });
  const result = await finish(entries,failure);
  if (result.error) {
    await finish([],'persistence_failed');
    return Response.json({runId:run.id,error:'persistence_failed'}, {status:500});
  }
  if (failure) return Response.json({runId:run.id,error:failure}, {status:502});
  return Response.json({runId:run.id,received:entries.length,synchronized:entries.length-result.data,errors:result.data});
});
