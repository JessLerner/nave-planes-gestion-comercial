import {Buffer} from 'node:buffer';
import type {PoolClient} from 'pg';
import {runPriceListUpdate} from './price-list-manual-update';
import type {PriceBackup} from './price-sheet-backup';

type Writer = Parameters<typeof runPriceListUpdate>[2]['invokeWriter'];

type Prepared = Omit<PriceBackup,'content'> & {contentBase64:string};

export async function resumePreparedPriceSheet(db: PoolClient, jobId: string, invokeWriter: Writer) {
  await db.query(`update public.price_sheet_jobs set state='error',finished_at=clock_timestamp(),
    prepared_batch=null,message='No se pudo confirmar el respaldo. Se conservaron las listas vigentes.'
    where id=$1 and state='running' and prepared_batch is not null and backup_attempts>=3
    and backup_retry_after<=clock_timestamp()`,[jobId]);
  const claim = (await db.query<{payload_hash:string;prepared_batch:Prepared[];backup_attempts:number}>(`
    update public.price_sheet_jobs set backup_attempts=backup_attempts+1,
      backup_retry_after=clock_timestamp()+interval '2 minutes'
    where id=$1 and state='running' and requires_backup and prepared_batch is not null
      and backup_attempts<3 and (backup_retry_after is null or backup_retry_after<=clock_timestamp())
    returning payload_hash,prepared_batch,backup_attempts`,[jobId])).rows[0];
  if (!claim) return;
  try {
    await confirmPreparedPriceSheet(db,jobId,claim.payload_hash,
      claim.prepared_batch.map(({contentBase64,...version})=>({...version,content:Buffer.from(contentBase64,'base64')})),
      invokeWriter);
  } catch (error) {
    const terminal = claim.backup_attempts >= 3 || (error as {code?:string})?.code === 'P0001';
    await db.query(`update public.price_sheet_jobs set state=case when $3 then 'error' else 'running' end,
      prepared_batch=case when $3 then null else prepared_batch end,
      finished_at=case when $3 then clock_timestamp() else null end,
      backup_retry_after=clock_timestamp()+interval '3 seconds',
      message=case when $3 then 'No se pudo confirmar el respaldo y publicar. Se conservaron las listas vigentes.' else null end
      where id=$1 and state='running' and backup_attempts=$2`,[jobId,claim.backup_attempts,terminal]);
  }
}

export async function confirmPreparedPriceSheet(
  db: PoolClient, jobId: string, payloadHash: string, versions: PriceBackup[], invokeWriter: Writer,
) {
  return runPriceListUpdate(jobId,{
    kind:'publish',
    async promote(id,receipts) {
      await db.query('select public.confirm_price_sheet_batch($1,$2,$3::jsonb)',[
        id,payloadHash,JSON.stringify(receipts),
      ]);
    },
  },{
    dispatchReader:async id => ({jobId:id,versions}),
    invokeWriter,
  });
}
