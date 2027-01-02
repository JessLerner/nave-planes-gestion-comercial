import { createHash } from 'node:crypto';
import { PriceScriptResponseError } from './price-sheet-backup-transport';

export type PriceBackup = {
  versionId: string;
  period: string;
  snapshotHash: string;
  content: Uint8Array;
  format?: 'xlsx';
  displayName?: string;
  verifyContent?: (content: Uint8Array) => void;
};

export type PriceBackupReceipt = {
  key: string;
  digest: string;
};

export type PriceBackupDestination = {
  read(key: string): Promise<Uint8Array | null>;
  // The destination must implement atomic creation by key, including across workers.
  createIfAbsent(key: string, content: Uint8Array, displayName?: string): Promise<void>;
};

export type ConfirmedPriceBackup = PriceBackupReceipt & {
  versionId: string;
  snapshotHash: string;
};

export async function backupBeforePricePromotion(
  versions: PriceBackup[],
  destination: PriceBackupDestination,
  // The caller promotes the entire batch in one transaction after rechecking
  // the draft hashes, current bases and commercial adjustments under lock.
  promoteBatch: (confirmed: ConfirmedPriceBackup[]) => Promise<void>,
) {
  if (!versions.length || new Set(versions.map(version => version.versionId)).size !== versions.length) {
    throw new Error('El lote de respaldo está vacío o contiene versiones repetidas.');
  }
  const confirmed: ConfirmedPriceBackup[] = [];
  for (const version of versions) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(version.period) ||
        !/^[a-f0-9-]{36}$/i.test(version.versionId) || !/^[a-f0-9]{64}$/i.test(version.snapshotHash)) {
      throw new Error('No se pudo identificar la versión que requiere respaldo.');
    }
    const digest = createHash('sha256').update(version.content).digest('hex');
    const key = version.period.replace('-', '/') + '/' + version.versionId + (version.format === 'xlsx' ? '.xlsx' : '.json');
    let saved = await destination.read(key);
    if (saved === null) {
      let createFailure: unknown;
      try {
        await destination.createIfAbsent(key,version.content,version.displayName);
      } catch (error) {
        createFailure = error;
        // A lost response can follow a successful write. Only a verified read
        // may confirm the copy, never the create response alone.
      }
      saved = await destination.read(key);
      if (saved === null) {
        if (createFailure instanceof PriceScriptResponseError) throw createFailure;
        throw new PriceScriptResponseError('missing_after_create');
      }
    }
    if (saved === null || createHash('sha256').update(saved).digest('hex') !== digest) {
      throw new PriceScriptResponseError('read_digest','El respaldo privado de una versión no coincide con el contenido preparado.');
    }
    version.verifyContent?.(saved);
    confirmed.push({key,digest,versionId:version.versionId,snapshotHash:version.snapshotHash});
  }
  await promoteBatch(confirmed);
}
