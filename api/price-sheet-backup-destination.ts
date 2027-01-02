import { PriceScriptResponseError } from './price-sheet-backup-transport';
import { Buffer } from 'node:buffer';
import type { PriceBackupDestination } from './price-sheet-backup';

type BackupRequest =
  | { action: 'read'; key: string }
  | { action: 'create'; key: string; contentBase64: string; displayName?: string };

// The transport belongs to the server and must authenticate the dedicated writer.
// No URL, bearer token or file content is exposed through the frontend.
export function priceBackupDestination(
  invokeAuthenticatedWriter: (request: BackupRequest) => Promise<unknown>,
): PriceBackupDestination {
  return {
    async read(key) {
      const response = await invokeAuthenticatedWriter({action:'read',key}) as {contentBase64?:unknown} | null;
      if (response?.contentBase64 === null) return null;
      if (typeof response?.contentBase64 !== 'string' ||
          !/^[A-Za-z0-9+/]*={0,2}$/.test(response.contentBase64)) {
        throw new PriceScriptResponseError('read_shape');
      }
      const bytes = Buffer.from(response.contentBase64,'base64');
      if (bytes.toString('base64') !== response.contentBase64) throw new PriceScriptResponseError('read_base64');
      return bytes;
    },
    async createIfAbsent(key,content,displayName) {
      const response = await invokeAuthenticatedWriter({
        action:'create',key,contentBase64:Buffer.from(content).toString('base64'),
        ...(displayName ? {displayName} : {}),
      }) as {created?:unknown} | null;
      if (typeof response?.created !== 'boolean') throw new PriceScriptResponseError('create_shape');
    },
  };
}
