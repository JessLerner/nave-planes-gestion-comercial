import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';
import type {PoolClient} from 'pg';
import {PriceScriptResponseError} from './price-sheet-backup-transport';
import {backupBeforePricePromotion} from './price-sheet-backup';
import {priceBackupDestination} from './price-sheet-backup-destination';
import type {PriceBackup, ConfirmedPriceBackup, PriceBackupDestination} from './price-sheet-backup';
import {encodePriceWorkbook, readVerifiedPriceWorkbook, type PriceWorkbookSnapshot} from './price-sheet-workbook';

type Writer = Parameters<typeof priceBackupDestination>[0];

type Prepared = Pick<PriceBackup,'versionId'|'period'|'snapshotHash'> & {
  brand:string; versionNumber:number; contentBase64:string; workbookDigest?:string;
  verifiedBackup?: ConfirmedPriceBackup;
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
    prepared_batch=(select jsonb_agg(value-'contentBase64' order by ordinal)
      from jsonb_array_elements(prepared_batch) with ordinality as b(value,ordinal)),
    message='No se pudo confirmar el respaldo. Se conservaron las listas vigentes.'
    where id=$1 and state='running' and prepared_batch is not null and backup_attempts>=3
    and backup_retry_after<=clock_timestamp()`,[jobId]);
  const claim = (await db.query<{
    payload_hash:string; prepared_batch:Prepared[]; backup_attempts:number; claim_until:string;
  }>(`
    update public.price_sheet_jobs set backup_attempts=backup_attempts+1,
      backup_retry_after=clock_timestamp()+interval '2 minutes'
    where id=$1 and state='running' and requires_backup and prepared_batch is not null
      and backup_attempts<3 and (backup_retry_after is null or backup_retry_after<=clock_timestamp())
    returning payload_hash,prepared_batch,backup_attempts,backup_retry_after::text as claim_until`,[jobId])).rows[0];
  if (!claim) return;
  const guard = [jobId,claim.payload_hash,claim.claim_until];
  let phase: 'workbook' | 'drive' | 'persist_receipt' | 'promotion' = 'workbook';
  try {
    const next = claim.prepared_batch.find(version=>!version.verifiedBackup);
    if (!next) {
      phase = 'promotion';
      await db.query('begin');
      try {
        await db.query("select pg_advisory_xact_lock(hashtext('monthly-price-sheet'))");
        const owned = await db.query(`
          select 1 from public.price_sheet_jobs where id=$1 and state='running'
          and payload_hash=$2 and backup_retry_after=$3::timestamptz for update`,guard);
        if (owned.rowCount) {
          await db.query('select public.confirm_price_sheet_batch($1,$2,$3::jsonb)',[
            jobId,claim.payload_hash,JSON.stringify(claim.prepared_batch.map(version=>version.verifiedBackup)),
          ]);
        }
        await db.query('commit');
      } catch (error) {
        await db.query('rollback');
        throw error;
      }
      return;
    }

    const source = Buffer.from(next.contentBase64,'base64');
    if (hash(source) !== next.snapshotHash) throw new Error('El snapshot preparado no coincide.');
    const content = encodePriceWorkbook(next.versionId,next.period,JSON.parse(source.toString('utf8')) as PriceWorkbookSnapshot);
    const workbookDigest = hash(content);
    if (next.workbookDigest && next.workbookDigest !== workbookDigest) {
      throw new Error('Cambió la codificación de un respaldo pendiente.');
    }
    const verifyContent = (bytes:Uint8Array) => { readVerifiedPriceWorkbook(bytes,next); };
    verifyContent(content);
    const displayName = priceWorkbookDisplayName(next.brand,next.period,next.versionNumber);
    phase = 'drive';
    await backupBeforePricePromotion(
      [{...next,content,displayName,format:'xlsx',verifyContent}],priceBackupDestination(invokeWriter),
      async ([verifiedBackup]) => {
        phase = 'persist_receipt';
        const batch = claim.prepared_batch.map(version =>
          version.versionId === next.versionId ? {...version,workbookDigest,verifiedBackup} : version);
        await db.query(`update public.price_sheet_jobs set prepared_batch=$4::jsonb,
          backup_attempts=0, backup_retry_after=null
          where id=$1 and state='running' and payload_hash=$2 and backup_retry_after=$3::timestamptz`,
        [...guard,JSON.stringify(batch)]);
      },
    );
  } catch (error) {
    const message = {
      workbook: 'No se pudo generar o verificar el Excel del respaldo.',
      drive: 'No se pudo escribir o verificar el respaldo en Google Drive.',
      persist_receipt: 'No se pudo registrar el recibo del respaldo.',
      promotion: 'El respaldo se verificó, pero no se pudo publicar el lote.',
    }[phase] + ' Se conservaron las listas vigentes.';
    console.warn('price_sheet_backup_failed', {
      jobId, attempt:claim.backup_attempts, phase,
      reason:error instanceof PriceScriptResponseError ? error.reason : undefined,
    });
    const terminal = claim.backup_attempts >= 3 || (error as {code?:string})?.code === 'P0001';
    await db.query(`update public.price_sheet_jobs set state=case when $4 then 'error' else 'running' end,
      prepared_batch=case when $4 then (select jsonb_agg(value-'contentBase64' order by ordinal)
        from jsonb_array_elements(prepared_batch) with ordinality as b(value,ordinal)) else prepared_batch end,
      finished_at=case when $4 then clock_timestamp() else null end,
      backup_retry_after=clock_timestamp()+interval '3 seconds',
      message=case when $4 then $5 else null end
      where id=$1 and state='running' and payload_hash=$2 and backup_retry_after=$3::timestamptz`,
    [...guard,terminal,message]);
  }
}
