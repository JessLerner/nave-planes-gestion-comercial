import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import type {PoolClient} from 'pg';
import {PriceScriptResponseError} from './price-sheet-backup-transport';
import {runPriceListUpdate} from './price-list-manual-update';
import type {PriceBackup, ConfirmedPriceBackup, PriceBackupDestination} from './price-sheet-backup';
import {encodePriceWorkbook, readVerifiedPriceWorkbook, type PriceWorkbookSnapshot} from './price-sheet-workbook';

type Writer = Parameters<typeof runPriceListUpdate>[2]['invokeWriter'];

type Prepared = Pick<PriceBackup,'versionId'|'period'|'snapshotHash'> & {
  brand:string; versionNumber:number; contentBase64:string; workbookDigest?:string;
};

const hash = (content:Uint8Array) => createHash('sha256').update(content).digest('hex');

export function priceWorkbookDisplayName(brand:string,period:string,versionNumber:number) {
  const label = brand.normalize('NFC').replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-|-$/g,'');
  if (!label || label.length > 60 || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period) ||
      !Number.isSafeInteger(versionNumber) || versionNumber < 1) {
    throw new Error('No se pudo identificar el nombre comercial del respaldo.');
  }
  return 'Listas - '+label+' - '+period+' - v'+versionNumber+'.xlsx';
}

export async function readPriceHistoryBackup(destination:PriceBackupDestination, receipt:ConfirmedPriceBackup, period:string) {
  const prefix = period.replace('-','/') + '/' + receipt.versionId;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period) ||
      (receipt.key !== prefix + '.xlsx' && receipt.key !== prefix + '.json')) {
    throw new Error('Referencia de respaldo inválida.');
  }
  const stored = await destination.read(receipt.key);
  if (!stored || hash(stored) !== receipt.digest) throw new Error('No se pudo verificar el respaldo histórico.');
  if (receipt.key.endsWith('.xlsx')) {
    return readVerifiedPriceWorkbook(stored,{versionId:receipt.versionId,period,snapshotHash:receipt.snapshotHash});
  }
  return JSON.parse(Buffer.from(stored).toString('utf8')) as unknown;
}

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
  let phase: 'workbook' | 'persist_digest' | 'drive' | 'promotion' = 'workbook';
  try {
    const workbooks = claim.prepared_batch.map(version=>{
      const source = Buffer.from(version.contentBase64,'base64');
      if (hash(source) !== version.snapshotHash) throw new Error('El snapshot preparado no coincide.');
      const content = encodePriceWorkbook(version.versionId,version.period,JSON.parse(source.toString('utf8')) as PriceWorkbookSnapshot);
      const workbookDigest = hash(content);
      if (version.workbookDigest && version.workbookDigest !== workbookDigest) {
        throw new Error('Cambió la codificación de un respaldo pendiente.');
      }
      const verifyContent = (bytes:Uint8Array) => { readVerifiedPriceWorkbook(bytes,version); };
      verifyContent(content);
      const displayName = priceWorkbookDisplayName(version.brand,version.period,version.versionNumber);
      return {metadata:{...version,workbookDigest},backup:{...version,content,displayName,format:'xlsx' as const,verifyContent}};
    });
    phase = 'persist_digest';
    const pinned = await db.query(`update public.price_sheet_jobs set prepared_batch=$3::jsonb
      where id=$1 and state='running' and backup_attempts=$2`,[
        jobId,claim.backup_attempts,JSON.stringify(workbooks.map(({metadata})=>metadata)),
      ]);
    if (!pinned.rowCount) return;
    phase = 'drive';
    await confirmPreparedPriceSheet(db,jobId,claim.payload_hash,workbooks.map(({backup})=>backup),invokeWriter,
      () => { phase = 'promotion'; });
  } catch (error) {
    const failure = phase as 'workbook' | 'persist_digest' | 'drive' | 'promotion';
    const message = {
      workbook: 'No se pudo generar o verificar el Excel del respaldo.',
      persist_digest: 'No se pudo registrar la huella del respaldo.',
      drive: 'No se pudo escribir o verificar el respaldo en Google Drive.',
      promotion: 'El respaldo se verificó, pero no se pudo publicar el lote.',
    }[failure] + ' Se conservaron las listas vigentes.';
    console.warn('price_sheet_backup_failed', {
      jobId, attempt:claim.backup_attempts, phase:failure,
      reason:error instanceof PriceScriptResponseError ? error.reason : undefined,
    });
    const terminal = claim.backup_attempts >= 3 || (error as {code?:string})?.code === 'P0001';
    await db.query(`update public.price_sheet_jobs set state=case when $3 then 'error' else 'running' end,
      prepared_batch=case when $3 then null else prepared_batch end,
      finished_at=case when $3 then clock_timestamp() else null end,
      backup_retry_after=clock_timestamp()+interval '3 seconds',
      message=case when $3 then $4 else null end
      where id=$1 and state='running' and backup_attempts=$2`,[jobId,claim.backup_attempts,terminal,message]);
  }
}

export async function confirmPreparedPriceSheet(
  db: PoolClient, jobId: string, payloadHash: string, versions: PriceBackup[], invokeWriter: Writer, beforePromotion?: () => void,
) {
  return runPriceListUpdate(jobId,{
    kind:'publish',
    async promote(id,receipts) {
      beforePromotion?.();
      await db.query('select public.confirm_price_sheet_batch($1,$2,$3::jsonb)',[
        id,payloadHash,JSON.stringify(receipts),
      ]);
    },
  },{
    dispatchReader:async id => ({jobId:id,versions}),
    invokeWriter,
  });
}
