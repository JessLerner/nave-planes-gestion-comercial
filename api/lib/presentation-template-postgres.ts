import type { PoolClient } from 'pg';
import type { PrivatePresentationTemplates } from '../presentation-pdf-download';

export const templateVersion = 'rev17/v1';
const names = new Set(['administrative.json', 'sales-minute.pdf', 'cash.json', 'cash-sheet.pdf']);

export function postgresTemplateReader(db: Pick<PoolClient, 'query'>): PrivatePresentationTemplates {
  return {
    async get(key) {
      const prefix = templateVersion + '/';
      if (!key.startsWith(prefix)) return null;
      const name = key.slice(prefix.length);
      if (!names.has(name)) return null;
      const { rows: [row] } = await db.query<{ content: Uint8Array }>(
        `select content from presentation_private.templates
         where version = $1 and object_name = $2 and sha256 = encode(pg_catalog.sha256(content),'hex')`,
        [templateVersion, name],
      );
      if (!row) return null;
      const bytes = new Uint8Array(row.content);
      return {
        arrayBuffer: async () => bytes.buffer,
        json: async () => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
      };
    },
  };
}
