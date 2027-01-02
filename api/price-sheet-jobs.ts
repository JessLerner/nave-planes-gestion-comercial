import type { PoolClient } from 'pg';

export type SheetJob = {
  id: string;
  state: 'pending' | 'running' | 'success' | 'error';
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  results: Array<{ brand: string; status: 'published' | 'pending_review' | 'unchanged' | 'error' | 'indeterminate' }> | null;
  message: string | null;
  backup_verified?: number;
  backup_total?: number;
};
const fields = 'id,state,created_at,started_at,finished_at,results,message';
const statusFields = fields + `, case when jsonb_typeof(prepared_batch)='array' then
  jsonb_array_length(prepared_batch) end as backup_total,
  case when jsonb_typeof(prepared_batch)='array' then
  (select count(*)::int from jsonb_array_elements(prepared_batch) v
    where v ? 'verifiedBackup') end as backup_verified`;

export async function expireSheetJobs(db: PoolClient) {
  await db.query(`update public.price_sheet_jobs
    set state='error', finished_at=clock_timestamp(), lease_until=null,
        message='Se agotaron los intentos. Podés volver a solicitar la actualización.'
    where state='running' and attempts>=3 and lease_until<=clock_timestamp()`);
}

// Job status must be fresh even when the shared Hyperdrive caches SELECTs.
export async function latestSheetJob(db: PoolClient) {
  await expireSheetJobs(db);
  return (await db.query<SheetJob>(`select ${statusFields} from public.price_sheet_jobs where created_at<=now() order by created_at desc,id desc limit 1`)).rows[0] ?? null;
}

export async function enqueueSheetJob(db: PoolClient, userId: string, requiresBackup = false) {
  await expireSheetJobs(db);
  if (requiresBackup) {
    return (await db.query<SheetJob>(`insert into public.price_sheet_jobs(requested_by,requires_backup)
      values($1,true) on conflict ((true)) where state in ('pending','running')
      do update set requested_by=public.price_sheet_jobs.requested_by returning ${fields}`,[userId])).rows[0];
  }
  return (await db.query<SheetJob>(`insert into public.price_sheet_jobs(requested_by)
    values($1) on conflict ((true)) where state in ('pending','running')
    do update set requested_by=public.price_sheet_jobs.requested_by returning ${fields}`,[userId])).rows[0];
}

export async function claimSheetJob(db: PoolClient, claimId: string, jobId: string) {
  await expireSheetJobs(db);
  await db.query("delete from public.price_sheet_claims where created_at < clock_timestamp()-interval '10 minutes'");
  const inserted = await db.query('insert into public.price_sheet_claims(id) values($1) on conflict do nothing',[claimId]);
  if (!inserted.rowCount) {
    return (await db.query<{ id: string }>(`select j.id from public.price_sheet_claims c
      join public.price_sheet_jobs j on j.id=c.job_id where c.id=$1 and j.lease_id=$1 and j.id=$2
      and j.state='running' and j.lease_until>clock_timestamp()`,[claimId,jobId])).rows[0] ?? null;
  }
  const job = (await db.query<{ id: string }>(`update public.price_sheet_jobs
    set state='running', attempts=attempts+1, lease_id=$1,
        started_at=clock_timestamp(), lease_until=clock_timestamp()+interval '3 minutes'
    where id=(select id from public.price_sheet_jobs
      where id=$2 and attempts<3 and (state='pending' or (state='running' and lease_until<=clock_timestamp()))
      order by created_at for update skip locked limit 1) returning id`,[claimId,jobId])).rows[0];
  if (job) await db.query('update public.price_sheet_claims set job_id=$2 where id=$1',[claimId,job.id]);
  return job ?? null;
}

export async function readManualJob(db: PoolClient, id: string) {
  return (await db.query<SheetJob>(`select ${statusFields} from public.price_sheet_jobs where id=$1 and created_at<=now()`,[id])).rows[0];
}