import { authenticatedPriceAppsScript } from './price-sheet-backup-transport';
import { enqueueSheetJob, latestSheetJob, readManualJob } from './price-sheet-jobs';
import { resumePreparedPriceSheet } from './price-sheet-confirm';
import { databasePool } from './lib/database';

type Request = { method?: string; headers?: Record<string, string | string[] | undefined>; body?: unknown };
type Response = { status: (code: number) => Response; json: (body: unknown) => Response };
type Profile = { role: string };

const connectionString = process.env.POSTGRES_URL || process.env.DATABASE_URL || '';
const pool = databasePool(connectionString);

async function authenticatedUserId(request: Request) {
  const authorizationHeader = request.headers?.authorization;
  const authorization = Array.isArray(authorizationHeader) ? authorizationHeader[0] : authorizationHeader;
  if (!authorization?.startsWith('Bearer ') || !process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) return null;
  const result = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, {
    headers: { Authorization: authorization, apikey: process.env.SUPABASE_ANON_KEY },
  });
  return result.ok ? ((await result.json() as { id?: string }).id || null) : null;
}

export default async function handler(request: Request, response: Response) {
  if (!connectionString) return response.status(503).json({ success: false, message: 'La base operativa no está configurada.' });
  const userId = await authenticatedUserId(request);
  if (!userId) return response.status(401).json({ success: false, message: 'Sesión no válida o vencida.' });
  const db = await pool.connect();
  let transaction = false;
  try {
    const profile = (await db.query<Profile>('select role from public.profiles where id=$1',[userId])).rows[0];
    if (!profile) return response.status(403).json({ success: false, message: 'Tu cuenta no tiene perfil operativo.' });
    const canManage = profile.role === 'admin' || profile.role === 'direccion';
    const scriptUrl = process.env.LISTAS_MANUAL_WEB_APP_URL ?? '';
    const scriptKey = process.env.LISTAS_READER_HMAC ?? '';
    const mode = process.env.PRICE_SHEETS_BRIDGE_MODE;
    const withBackup = mode === 'manual-backup';
    const writerUrl = process.env.LISTAS_BACKUP_WEB_APP_URL ?? '';
    const writerKey = process.env.LISTAS_BACKUP_HMAC ?? '';
    const validUrl = (url:string) => /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url);
    const canSync = canManage && (mode === 'manual-draft' ||
      (withBackup && validUrl(writerUrl) && writerUrl !== scriptUrl && writerKey.length >= 32 && writerKey !== scriptKey))
      && /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(scriptUrl) && scriptKey.length >= 32;
    const canReadFactory = canManage;
    async function advanceJob(jobId:string, state:string, recoverExpired = false) {
      if (withBackup && state === 'pending' && (await db.query(`
        update public.price_sheet_jobs set state='error',finished_at=clock_timestamp(),
          message='Google no reclamó el pedido. Se conservaron las listas vigentes.'
        where id=$1 and state='pending' and requires_backup
          and created_at<clock_timestamp()-interval '3 minutes'`,[jobId])).rowCount) {
        return readManualJob(db,jobId);
      }
      if (state === 'pending' || (state === 'running' && recoverExpired &&
          (await db.query("select 1 from public.price_sheet_jobs where id=$1 and requires_backup and prepared_batch is null and lease_until<=clock_timestamp()",[jobId])).rowCount)) {
        try {
          const invoke = authenticatedPriceAppsScript({url:scriptUrl,signingKey:scriptKey,purpose:'reader'});
          await invoke({action:'run_listas_draft',jobId});
        } catch { /* A completed delivery can outlive the dispatch HTTP response. */ }
        if (withBackup) return readManualJob(db,jobId);
      }
      if (withBackup) {
        await resumePreparedPriceSheet(db,jobId,authenticatedPriceAppsScript({url:writerUrl,signingKey:writerKey,purpose:'backup'}));
      }
      return readManualJob(db,jobId);
    }
    if (request.method === 'POST') {
      if (!canManage) return response.status(403).json({ success:false,message:'Sólo Dirección o Administración General puede actualizar listas.' });
      if (!canSync) return response.status(503).json({success:false,message:'La actualización de Listas está temporalmente deshabilitada.'});
      const action = (request.body as {action?:unknown} | null)?.action;
      if (action === 'sheet_job_status') {
        const latest = await latestSheetJob(db);
        const job = withBackup && latest && ['pending','running'].includes(latest.state) ? await advanceJob(latest.id,latest.state,true) : latest;
        const {rows:[last]} = await db.query<{finished_at:string}>(
          "select finished_at from public.price_sheet_jobs where state='success' and finished_at is not null order by finished_at desc limit 1");
        return response.status(200).json({success:true,job,last_success_at:last?.finished_at ?? null});
      }
      if (action !== 'sync_google_sheet') {
        return response.status(400).json({success:false,message:'La lista se actualiza desde la hoja oficial.'});
      }
      if (!process.env.PRICE_SHEETS_SPREADSHEET_ID) return response.status(503).json({success:false,message:'La fuente de Listas no está configurada.'});
      const job = await enqueueSheetJob(db,userId,withBackup);
      const confirmed = withBackup ? job : await advanceJob(job.id,job.state);
      return response.status(202).json({success:true,job:confirmed});
    }
    if (request.method !== 'GET') return response.status(405).json({success:false,message:'Método no permitido.'});
    await db.query('begin isolation level repeatable read read only');
    transaction = true;
    const versions = await db.query("select id,brand,name,effective_date,version_number,status from public.price_list_versions where sheet_snapshot_hash is not null and (status in ('published_to_managers','archived') or (status='draft' and $1::boolean)) order by effective_date desc,version_number desc,brand",[canManage]);
    const ids = versions.rows.map(row=>row.id);
    const factoryColumns = canReadFactory ? ",factory.cuota_1_value,item.source_details->>'firstHeader' as first_header" : '';
    const factoryJoin = canReadFactory ? 'left join public.price_list_factory_values factory on factory.price_list_item_id=item.id' : '';
    const items = await db.query(
      'select item.id,item.price_list_version_id,item.model,item.plan_type,item.total_installments,item.basic_value,item.pure_installment,item.delivery_terms,item.subscription_normal_1 as normal_1,item.subscription_normal_3 as normal_3,item.subscription_ultra as ultra'
      +factoryColumns+' from public.price_list_items item '+factoryJoin+' where item.price_list_version_id=any($1::uuid[]) order by item.sort_order,item.id',[ids]);
    const segments = await db.query(
      'select s.price_list_item_id,s.installment_from,s.installment_to,s.total_value,s.sort_order,s.source_label from public.price_list_installment_segments s join public.price_list_items i on i.id=s.price_list_item_id where i.price_list_version_id=any($1::uuid[]) order by s.installment_from',[ids]);
    await db.query('commit');
    transaction = false;
    return response.status(200).json({success:true,scope:canReadFactory?'manage':'supervisor',can_sync:canSync,versions:versions.rows,items:items.rows,segments:segments.rows});
  } catch (error) {
    if (transaction) await db.query('rollback');
    const message = error instanceof Error && !('code' in error) ? error.message : 'No se pudo procesar la lista.';
    return response.status(400).json({success:false,message});
  } finally { db.release(); }
}
