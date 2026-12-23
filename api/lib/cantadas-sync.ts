import { databasePool } from './database';
import { prepare, readExport, source } from '../../supabase/functions/sync-app-control-sales/export';

const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');

export async function reconcileCantadas(options: {
  endpoint: string; exportToken: string; sourceId?: string; expected?: Record<string, string | number>;
}) {
  const database = await pool.connect();
  try {
    await database.query('begin');
    // Serialize snapshots from the scheduler, editing flow, Parte Diario and the manual importer.
    const guard = await database.query('select pg_try_advisory_xact_lock(11024,11) as acquired');
    if (!guard.rows[0].acquired) throw Error('sync_busy');
    const { rows, legacy } = await readExport(options.endpoint, options.exportToken, fetch, 'exportCantadas');
    const prepared = prepare(rows, legacy);
    let entries = options.sourceId ? prepared.filter(entry => entry.id === options.sourceId) : prepared;
    if (options.sourceId && entries.length !== 1) throw Error('unconfirmed_source');
    if (options.expected) {
      const actual = entries[0]?.sale?.cantada?.rawFields;
      if (!actual || Object.entries(options.expected).some(([field, value]) =>
        !Object.hasOwn(actual, field) || (actual[field] ?? '') !== value)) throw Error('unconfirmed_edit');
    }
    if (!options.sourceId) {
      const snapshot = await database.query<{ external_id: string; revision: string | null; deleted: boolean }>(
        `select o.external_id,o.cantada_source->>'revision' revision,o.cantada_deleted_at is not null as deleted
           from public.sales_operations o
          where o.external_id = any($1::text[])
            and (o.cantada_deleted_at is not null or not exists (
              select 1 from public.source_sync_errors error join public.source_sync_runs failed on failed.id=error.run_id
              where failed.source_key=$2 and error.source_key=o.external_id and error.created_at>=o.source_updated_at
            ))`,
        [prepared.flatMap(entry => entry.sale ? [entry.sale.sourceKey] : []), source]);
      const previous = new Map(snapshot.rows.map(row => [row.external_id, row]));
      entries = prepared.filter(entry => {
        const saved = entry.sale && previous.get(entry.sale.sourceKey);
        return !saved || (!saved.deleted && saved.revision !== entry.sale?.cantada?.revision);
      });
    }
    const run = await database.query(
      `insert into public.source_sync_runs (source_key,source_sheet,imported_by,row_count,run_status,cantadas_full_snapshot)
       values ($1,'ID Ventas','sync-app-control-sales',0,'running',$2) returning id`, [source, !options.sourceId]);
    const result = await database.query('select public.finish_app_control_sales($1,$2::jsonb,null) as errors',
      [run.rows[0].id, JSON.stringify(entries)]);
    if (!options.sourceId) {
      await database.query('update public.source_sync_runs set row_count=$2 where id=$1', [run.rows[0].id, prepared.length]);
    }
    await database.query('commit');
    return { runId: run.rows[0].id as string, errors: Number(result.rows[0].errors), received: entries.length };
  } catch (error) {
    await database.query('rollback').catch(() => undefined);
    throw error;
  } finally {
    database.release();
  }
}
