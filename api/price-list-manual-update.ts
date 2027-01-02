import { backupBeforePricePromotion, type ConfirmedPriceBackup, type PriceBackup } from './price-sheet-backup';
import { priceBackupDestination } from './price-sheet-backup-destination';

type UpdateMode = { kind:'verify' } | {
  kind:'publish';
  // Only an authenticated server deployment wires this capability. Recheck
  // bases and preserve adjustments under the same transaction as promotion.
  promote(jobId: string, backups: ConfirmedPriceBackup[]): Promise<void>;
};

type UpdateDependencies = {
  // This must dispatch an authenticated read for the exact reserved job and
  // wait for that job's validated result. Enqueuing alone is not a read.
  dispatchReader(jobId: string): Promise<{jobId:string; versions:PriceBackup[]}>;
  invokeWriter: Parameters<typeof priceBackupDestination>[0];
};

export async function runPriceListUpdate(jobId: string, mode: UpdateMode, dependencies: UpdateDependencies) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(jobId)) {
    throw new Error('Pedido de Listas inválido.');
  }
  const read = await dependencies.dispatchReader(jobId);
  if (read.jobId !== jobId) throw new Error('La lectura no corresponde al pedido de Listas.');
  if (read.versions.length === 0) return {jobId,state:'unchanged' as const,backups:[]};
  if (mode.kind === 'verify' && read.versions.length !== 1) {
    throw new Error('El ensayo sólo admite una copia de verificación.');
  }
  let backups: ConfirmedPriceBackup[] = [];
  await backupBeforePricePromotion(read.versions,priceBackupDestination(dependencies.invokeWriter),async confirmed => {
    if (mode.kind === 'publish') await mode.promote(jobId,confirmed);
    backups = confirmed;
  });
  return {jobId,state:mode.kind === 'verify' ? 'verified' as const : 'published' as const,backups};
}
