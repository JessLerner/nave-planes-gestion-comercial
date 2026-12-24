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
      const snapshot = await database.query<{ external_id: string; revision: string | null }>(
        `select o.external_id,o.cantada_source->>'revision' revision
           from public.sales_operations o
          where o.external_id = any($1::text[])
            and not exists (
              select 1 from public.source_sync_errors error join public.source_sync_runs failed on failed.id=error.run_id
              where failed.source_key=$2 and error.source_key=o.external_id and error.created_at>=o.source_updated_at
            )`,
        [prepared.flatMap(entry => entry.sale ? [entry.sale.sourceKey] : []), source]);
      const previous = new Map(snapshot.rows.map(row => [row.external_id, row]));
      entries = prepared.filter(entry => {
        const saved = entry.sale && previous.get(entry.sale.sourceKey);
        return !saved || saved.revision !== entry.sale?.cantada?.revision;
      });
    }
    const run = await database.query(
      `insert into public.source_sync_runs (source_key,source_sheet,imported_by,row_count,run_status,cantadas_full_snapshot)
       values ($1,'ID Ventas','sync-app-control-sales',0,'running',$2) returning id`, [source, !options.sourceId]);
    const result = await database.query('select public.finish_app_control_sales($1,$2::jsonb,null) as errors',
      [run.rows[0].id, JSON.stringify(entries)]);
    if (!options.sourceId) {
      const findings = await database.query<{ source_sheet_row: number; error_code: string; source_key: string | null }>(
        'select source_sheet_row,error_code,source_key from public.source_sync_errors where run_id=$1',
        [run.rows[0].id]);
      const byRow = new Map(rows.map(row => [row['Fila de origen'], row['OP Cantadas']]));
      const pending = findings.rows.filter(row => !row.error_code.startsWith('excluded_')).map(row => {
        const raw = byRow.get(row.source_sheet_row) as { fields: object; dni: string | null };
        if (!raw) throw Error('unresolved_source_position');
        return { source_row: row.source_sheet_row, fields: raw.fields, search_dni: raw.dni, reason: row.error_code, source_key: row.source_key };
      });
      if (pending.length) await database.query(
        `insert into public.cantadas_unresolved(run_id,source_row,fields,search_dni,reason,source_key)
         select $1,source_row,fields,search_dni,reason,source_key from jsonb_to_recordset($2::jsonb)
           as row_data(source_row integer,fields jsonb,search_dni text,reason text,source_key text)`,
        [run.rows[0].id, JSON.stringify(pending)]);
      // Keep only the most recent unresolved projection. Audit codes remain in the existing run history.
      await database.query('delete from public.cantadas_unresolved where run_id<>$1', [run.rows[0].id]);
      await database.query(
        'update public.source_sync_runs set row_count=$2,cantadas_pending=$3,cantadas_excluded=$4 where id=$1',
        [run.rows[0].id, prepared.length, pending.length, findings.rows.length - pending.length]);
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
