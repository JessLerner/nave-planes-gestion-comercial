import { databasePool } from './lib/database';
import type { ApiRequest, ApiResponse } from './lib/http';
import { compareFoxImport } from '../src/services/fox/importFreshness';
import { officialFoxMonth } from './lib/fox-monthly';

type ImportedLead = {
  leadId?: unknown;
  entryDate?: unknown;
  managedAt?: unknown;
  closedAt?: unknown;
  foxUserName?: unknown;
  foxUserKey?: unknown;
  foxSupervisorName?: unknown;
  foxSupervisorKey?: unknown;
  status?: unknown;
  source?: unknown;
  channel?: unknown;
  branch?: unknown;
  brand?: unknown;
  closeReason?: unknown;
  sold?: unknown;
};

const rawConnectionString = process.env.POSTGRES_URL || process.env.DATABASE_URL || '';
const pool = databasePool(rawConnectionString);
const MAX_ROWS = 20_000;

const text = (value: unknown, max = 180) => {
  if (typeof value !== 'string') return null;
  const result = value.trim();
  return result && result.length <= max ? result : null;
};

const date = (value: unknown) => {
  const result = text(value, 10);
  return result && /^\d{4}-\d{2}-\d{2}$/.test(result) ? result : null;
};

const timestamp = (value: unknown) => {
  const result = text(value, 40);
  return result && !Number.isNaN(Date.parse(result)) ? result : null;
};

const normalizeUser = (value: string | null) => value
  ? value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ').toLowerCase()
  : null;

async function verifySupabaseAccessToken(req: ApiRequest) {
  const header = req.headers?.authorization;
  const authorization = Array.isArray(header) ? header[0] : header;
  if (!authorization?.startsWith('Bearer ')) return null;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  const response = await fetch(`${url}/auth/v1/user`, { headers: { Authorization: authorization, apikey: key } });
  if (!response.ok) return null;
  const user = await response.json() as { id?: string };
  return user.id ?? null;
}

export function cleanLead(row: ImportedLead) {
  const leadId = text(row.leadId, 80);
  if (!leadId || !/^[#A-Za-z0-9_-]+$/.test(leadId)) return null;
  const foxUserName = text(row.foxUserName);
  const foxUserKey = normalizeUser(text(row.foxUserKey) || foxUserName);
  const foxSupervisorName = text(row.foxSupervisorName);
  const foxSupervisorKey = normalizeUser(text(row.foxSupervisorKey) || foxSupervisorName);
  return {
    lead_id: leadId,
    entry_date: timestamp(row.entryDate)?.slice(0, 10) || null,
    managed_at: timestamp(row.managedAt),
    closed_at: timestamp(row.closedAt),
    fox_user_name: foxUserName,
    fox_user_key: foxUserKey,
    fox_supervisor_name: foxSupervisorName,
    fox_supervisor_key: foxSupervisorKey,
    lead_status: text(row.status),
    lead_source: text(row.source),
    channel: text(row.channel),
    branch: text(row.branch),
    brand: text(row.brand),
    close_reason: text(row.closeReason),
    sold: typeof row.sold === 'boolean' ? row.sold : null,
  };
}

// Use the server clock after acquiring the shared lock, including after a wait at midnight.
const art = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Argentina/Buenos_Aires', year: 'numeric', month: '2-digit',
  day: '2-digit',
});
function argentinaDate(instant: number) {
  const parts = Object.fromEntries(art.formatToParts(instant).map(({type,value}) => [type,value]));
  return [parts.year, parts.month, parts.day].join('-');
}
function automaticWindow(day: string, extractedAt: string) {
  return argentinaDate(Date.now()) === day && argentinaDate(Date.parse(extractedAt)) === day;
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Método no permitido.' });
  if (!rawConnectionString) return res.status(503).json({ success: false, message: 'La base operativa no está configurada.' });

  const userId = await verifySupabaseAccessToken(req);
  if (!userId) return res.status(401).json({ success: false, message: 'Sesión no válida o vencida.' });

  return importFoxReport(req, res, { userId });
}

type FoxImporter = { userId: string } | { deviceId: string; attemptId: string; slot?: string; manual?: boolean; batches?: number; rows?: number };

export async function importFoxReport(req: ApiRequest, res: ApiResponse, importer: FoxImporter) {
  if (!rawConnectionString) return res.status(503).json({ success: false, message: 'La base operativa no está configurada.' });
  const userId = 'userId' in importer ? importer.userId : null;
  const body = req.body as Record<string, unknown> | undefined;
  const snapshotDate = date(body?.snapshotDate);
  const periodStart = date(body?.periodStart);
  const periodEnd = date(body?.periodEnd);
  const fileName = text(body?.fileName, 240);
  const fileHash = text(body?.fileHash, 64);
  const extractedAt = timestamp(body?.extractedAt);
  const device = 'deviceId' in importer ? importer : null;
  const staged = device?.batches !== undefined;
  const sourceRows = Array.isArray(body?.leads) ? body.leads : [];
  const receivedRows = staged ? device.rows! : sourceRows.length;
  if (!snapshotDate || !periodStart || !periodEnd || !fileName || !fileHash || !extractedAt || Date.parse(extractedAt) > Date.now() + 60_000 || receivedRows < 1 || receivedRows > MAX_ROWS) {
    return res.status(400).json({ success: false, message: 'El reporte no tiene un formato o tamaño válido.' });
  }
  if (periodStart > periodEnd || snapshotDate < periodStart || snapshotDate > periodEnd || !/^[a-f0-9]{64}$/i.test(fileHash)) {
    return res.status(400).json({ success: false, message: 'Las fechas o la firma del reporte no son válidas.' });
  }
  let officialMonth: string | null;
  try { officialMonth = officialFoxMonth(body?.reportMode, periodStart, periodEnd); }
  catch { return res.status(400).json({success:false,message:'El reporte oficial debe comprender un mes completo.'}); }

  // No marker means manual or legacy. Never infer automatic coverage from a file or its time.
  const autoDay = body?.autoDay;
  if (device && officialMonth !== argentinaDate(Date.now()).slice(0,7) + '-01') {
    return res.status(400).json({success:false,message:'El conector requiere el mes vigente en Argentina.'});
  }
  if (!userId && !device?.manual && autoDay === undefined) return res.status(400).json({ success: false, message: 'El conector sólo admite importaciones programadas.' });
  if (autoDay !== undefined && (typeof autoDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(autoDay) ||
      officialMonth !== autoDay.slice(0, 7) + '-01' || snapshotDate !== periodEnd)) {
    return res.status(400).json({success:false,message:'La carga automática requiere el mes oficial vigente.'});
  }

  const rowsByLeadId = new Map<string, NonNullable<ReturnType<typeof cleanLead>>>();
  for (const sourceRow of sourceRows as ImportedLead[]) {
    if (!sourceRow || typeof sourceRow !== 'object') return res.status(400).json({ success: false, message: 'El reporte contiene filas inválidas.' });
    const lead = cleanLead(sourceRow);
    if (!lead) return res.status(400).json({ success: false, message: 'El reporte contiene IDs inválidos.' });
    rowsByLeadId.set(lead.lead_id, lead);
  }
  const leads = [...rowsByLeadId.values()];
  if (!staged && leads.length === 0) return res.status(400).json({ success: false, message: 'No se encontraron IDs de Fox válidos.' });

  const db = await pool.connect();
  try {
    if (userId) {
      const profile = await db.query(`select role from public.profiles where id = $1 limit 1`, [userId]);
      if (profile.rows[0]?.role !== 'admin' && profile.rows[0]?.role !== 'direccion') {
        return res.status(403).json({ success: false, message: 'Sólo Administración puede importar reportes de Fox.' });
      }
    }

    await db.query('begin');
    // All full-report publications serialize, including replacements of the
    // same day. The delete and inserts remain invisible until commit.
    await db.query("select pg_advisory_xact_lock(hashtext('nave:fox:full-report'))");
    if (staged) {
      const receipt = await db.query(`
        select id as "runId", stored_rows as stored from public.fox_import_runs
        where status='completed' and stored_rows>0
          and summary->>'connectorDevice'=$1 and summary->>'connectorAttempt'=$2
        limit 1
      `, [device.deviceId, device.attemptId]);
      if (receipt.rows[0]) {
        await db.query('rollback');
        return res.status(200).json({success:true, ...receipt.rows[0]});
      }
      const batches = await db.query(`
        select count(*)::int as batches, coalesce(sum(row_count),0)::int as rows,
          max(batch_number) as last
        from public.fox_connector_batches where device_id=$1 and attempt_id=$2
      `, [device.deviceId, device.attemptId]);
      const counts = batches.rows[0];
      if (counts.batches !== device.batches || counts.rows !== receivedRows || counts.last !== device.batches! - 1) {
        await db.query('rollback');
        return res.status(409).json({success:false,message:'Faltan lotes del reporte Fox.'});
      }
    }

    if (typeof autoDay === 'string') {
      if (!automaticWindow(autoDay, extractedAt)) {
        await db.query('rollback');
        return res.status(409).json({success:false,message:'La carga automática exige el día actual en Argentina.'});
      }
      // A later manual import can replace the monthly pointer, but not this confirmation.
      const covered = await db.query(`
        select id, stored_rows from public.fox_import_runs
        where status='completed' and stored_rows > 0 and summary->>'via'='full_report'
          and summary->>'autoDay'=$1 and period_start=$2 and period_end=$3 and snapshot_date=$3
          and ($4::text is null or summary->>'autoSlot'=$4)
        order by created_at, id limit 1
      `, [autoDay, periodStart, periodEnd, device?.slot ?? null]);
      if (covered.rows[0]) {
        await db.query('rollback');
        const {id, stored_rows} = covered.rows[0];
        return res.status(200).json({success:true,alreadyCovered:true,runId:id,stored:stored_rows});
      }
    }
    if (officialMonth) {
      const history = await db.query(`select to_regclass('public.fox_monthly_runs') as runs, to_regclass('public.fox_monthly_scopes') as scopes`);
      if (!history.rows[0]?.runs || !history.rows[0]?.scopes) {
        await db.query('rollback');
        return res.status(503).json({success:false,message:'El historial mensual todavía no está disponible.'});
      }
    }
    const last = await db.query<{ id: string; extracted_at: string | null; source_file_sha256: string; stored_rows: number; unmapped_rows: number; period_start: string; period_end: string; snapshot_date: string }>(`select id, summary->>'extractedAt' as extracted_at, source_file_sha256, stored_rows, unmapped_rows, period_start::text, period_end::text, snapshot_date::text from public.fox_import_runs where status='completed' and summary->>'via'='full_report' order by created_at desc,id desc limit 1`);
    const previous = last.rows[0];
    const freshness = previous?.extracted_at ? compareFoxImport(
      { extractedAt, hash: fileHash, periodStart, periodEnd, snapshotDate },
      { extractedAt: previous.extracted_at, hash: previous.source_file_sha256, periodStart: previous.period_start, periodEnd: previous.period_end, snapshotDate: previous.snapshot_date },
    ) : 'newer';
    if (freshness !== 'newer') {
      let sameOfficialRun = true;
      if (freshness === 'repeat' && autoDay !== undefined) {
        await db.query('rollback');
        return res.status(409).json({success:false,message:'El reporte existente no acredita una carga automática. Extraé uno nuevo.'});
      }
      if (freshness === 'repeat' && previous && officialMonth) {
        const recorded = await db.query(`select import_run_id from public.fox_monthly_runs where month_start=$1::date`,[officialMonth]);
        sameOfficialRun = recorded.rows[0]?.import_run_id === previous.id;
      }
      await db.query('rollback');
      if (freshness === 'repeat' && previous) {
        if (!sameOfficialRun) return res.status(409).json({success:false,message:'Este reporte ya fue registrado sin historial oficial. Extraé un reporte nuevo para incluirlo.'});
        return res.status(200).json({ success: true, runId: previous.id, stored: previous.stored_rows, unmappedRows: previous.unmapped_rows, repeated: true });
      }
      return res.status(409).json({ success: false, message: 'El reporte no es más reciente que el último corte importado.' });
    }
    await db.query('delete from public.fox_lead_daily_snapshots where snapshot_date = $1', [snapshotDate]);
    const run = await db.query(`
      insert into public.fox_import_runs (
        snapshot_date, period_start, period_end, source_file_name, source_file_sha256, received_rows, imported_by, created_at
      ) values ($1, $2, $3, $4, $5, $6, $7, clock_timestamp()) returning id
    `, [snapshotDate, periodStart, periodEnd, fileName, fileHash, receivedRows, userId]);
    const runId = run.rows[0].id as string;

    const input = staged
      ? `select distinct on (lead->>'lead_id') lead
         from public.fox_connector_batches b
         cross join lateral jsonb_array_elements(b.leads) with ordinality as l(lead, position)
         where b.device_id=$3 and b.attempt_id=$4 and b.batch_number < $5
         order by lead->>'lead_id', b.batch_number desc, position desc`
      : `select lead from jsonb_array_elements($3::jsonb) lead`;

    await db.query(`
      with incoming as (${input})
      insert into public.fox_lead_daily_snapshots (
        snapshot_date, fox_lead_id, entry_date, managed_at, closed_at, fox_user_name, fox_user_key, fox_supervisor_name, fox_supervisor_key,
        seller_id, team_id, lead_status, lead_source, channel, branch, brand, close_reason, sold, import_run_id
      )
      select $1, r.lead_id, r.entry_date::date, r.managed_at::timestamptz, r.closed_at::timestamptz, r.fox_user_name, r.fox_user_key,
        r.fox_supervisor_name, r.fox_supervisor_key, m.seller_id, s.team_id, r.lead_status, r.lead_source, r.channel, r.branch, r.brand, r.close_reason, r.sold, $2::uuid
      from incoming
      cross join lateral jsonb_to_record(incoming.lead) as r(
        lead_id text, entry_date text, managed_at text, closed_at text, fox_user_name text, fox_user_key text, fox_supervisor_name text, fox_supervisor_key text,
        lead_status text, lead_source text, channel text, branch text, brand text,
        close_reason text, sold boolean
      )
      left join public.fox_user_mappings m on m.fox_user_key=r.fox_user_key
      left join public.sellers s on s.id=m.seller_id
      on conflict (snapshot_date, fox_lead_id) do update set
        entry_date = excluded.entry_date, managed_at = excluded.managed_at, closed_at = excluded.closed_at,
        fox_user_name = excluded.fox_user_name, fox_user_key = excluded.fox_user_key, fox_supervisor_name = excluded.fox_supervisor_name, fox_supervisor_key = excluded.fox_supervisor_key,
        seller_id = excluded.seller_id, team_id = excluded.team_id, lead_status = excluded.lead_status,
        lead_source = excluded.lead_source, channel = excluded.channel, branch = excluded.branch,
        brand = excluded.brand, close_reason = excluded.close_reason, sold = excluded.sold,
        import_run_id = excluded.import_run_id, imported_at = now()
    `, staged ? [snapshotDate, runId, device.deviceId, device.attemptId, device.batches] : [snapshotDate, runId, JSON.stringify(leads)]);

    await db.query(`
      insert into public.fox_leads as current_leads (
        fox_lead_id, first_seen_date, last_snapshot_date, entry_date, managed_at, closed_at, fox_user_name, fox_user_key, fox_supervisor_name, fox_supervisor_key,
        seller_id, team_id, lead_status, lead_source, channel, branch, brand, close_reason, sold, last_import_run_id
      )
      select fox_lead_id, $1::date, $1::date, entry_date, managed_at, closed_at, fox_user_name, fox_user_key,
        fox_supervisor_name, fox_supervisor_key, seller_id, team_id, lead_status, lead_source, channel, branch, brand, close_reason, sold, $2::uuid
      from public.fox_lead_daily_snapshots
      where snapshot_date = $1 and import_run_id = $2
      on conflict (fox_lead_id) do update set
        last_snapshot_date = excluded.last_snapshot_date, entry_date = excluded.entry_date, managed_at = excluded.managed_at,
        closed_at = excluded.closed_at, fox_user_name = excluded.fox_user_name, fox_user_key = excluded.fox_user_key, fox_supervisor_name = excluded.fox_supervisor_name, fox_supervisor_key = excluded.fox_supervisor_key,
        seller_id = excluded.seller_id, team_id = excluded.team_id, lead_status = excluded.lead_status,
        lead_source = excluded.lead_source, channel = excluded.channel, branch = excluded.branch, brand = excluded.brand,
        close_reason = excluded.close_reason, sold = excluded.sold, last_import_run_id = excluded.last_import_run_id,
        updated_at = now()
      where excluded.last_snapshot_date >= current_leads.last_snapshot_date
    `, [snapshotDate, runId]);

    const storedResult = await db.query(`
      select count(*)::int as stored, count(*) filter (where seller_id is null)::int as unmapped,
        coalesce(array_agg(distinct fox_user_name order by fox_user_name)
          filter (where seller_id is null and fox_user_name is not null), '{}') as names
      from public.fox_lead_daily_snapshots where snapshot_date=$1 and import_run_id=$2
    `, [snapshotDate, runId]);
    const {stored, unmapped, names} = storedResult.rows[0];
    if (staged) await db.query('delete from public.fox_connector_batches where device_id=$1 and attempt_id=$2', [device.deviceId, device.attemptId]);
    const summary = {
      ...('deviceId' in importer ? { connectorDevice: importer.deviceId, connectorAttempt: importer.attemptId, ...(importer.slot ? {autoSlot:importer.slot} : {}) } : {}),
      via: 'full_report', ...(autoDay === undefined ? {} : {autoDay}), extractedAt: new Date(extractedAt).toISOString(), stored, unmappedRows: unmapped, unmappedFoxUsers: names };
    await db.query(`update public.fox_import_runs set stored_rows = $2, unmapped_rows = $3, summary = $4::jsonb where id = $1`, [runId, stored, summary.unmappedRows, JSON.stringify(summary)]);
    if (officialMonth) {
      await db.query(`
        insert into public.fox_monthly_runs (month_start,period_start,period_end,extracted_at,imported_at,import_run_id)
        select $1::date,$2::date,$3::date,$4::timestamptz,created_at,id from public.fox_import_runs where id=$5
        on conflict (month_start) do update set period_start=excluded.period_start,period_end=excluded.period_end,
          extracted_at=excluded.extracted_at,imported_at=excluded.imported_at,import_run_id=excluded.import_run_id
      `,[officialMonth,periodStart,periodEnd,extractedAt,runId]);
      // Replace only aggregate rows for this month; existing individual snapshots are untouched here.
      await db.query(`delete from public.fox_monthly_scopes where month_start=$1::date`,[officialMonth]);
      await db.query(`
        insert into public.fox_monthly_scopes (month_start,seller_id,team_id,supervisor_staff_id,manager_staff_id,total_leads,sin_gestion,con_gestion,abiertos,cerrados,vendidos)
        select $1::date,s.seller_id,s.team_id,t.supervisor_staff_id,t.manager_staff_id,count(*)::int,
          count(*) filter (where lower(translate(trim(coalesce(s.lead_status,'')),'áéíóúü','aeiouu'))='sin gestion')::int,
          count(*) filter (where lower(translate(trim(coalesce(s.lead_status,'')),'áéíóúü','aeiouu'))<>'sin gestion')::int,
          count(*) filter (where lower(translate(trim(coalesce(s.lead_status,'')),'áéíóúü','aeiouu'))<>'cerrado')::int,
          count(*) filter (where lower(translate(trim(coalesce(s.lead_status,'')),'áéíóúü','aeiouu'))='cerrado')::int,
          count(*) filter (where s.sold is true)::int
        from public.fox_lead_daily_snapshots s left join public.teams t on t.id=s.team_id
        where s.import_run_id=$2 group by s.seller_id,s.team_id,t.supervisor_staff_id,t.manager_staff_id
      `,[officialMonth,runId]);
    }
    if (typeof autoDay === 'string' && !automaticWindow(autoDay, extractedAt)) {
      await db.query('rollback');
      return res.status(409).json({success:false,message:'Cambió el día operativo durante la carga automática.'});
    }
    await db.query('commit');
    return res.status(200).json(userId ? { success: true, runId, ...summary } : { success: true, runId, stored: summary.stored });
  } catch (error) {
    await db.query('rollback');
    console.error('Fox lead import failed');
    try {
      await db.query(`insert into public.fox_import_runs
        (snapshot_date, period_start, period_end, source_file_name, source_file_sha256, received_rows, imported_by, status, summary)
        values ($1,$2,$3,$4,$5,$6,$7,'failed', '{"code":"IMPORT_FAILED"}'::jsonb)`,
      [snapshotDate, periodStart, periodEnd, fileName, fileHash, receivedRows, userId]);
    } catch {
      console.error('Fox import failure could not be recorded');
    }
    return res.status(500).json({ success: false, message: 'No se pudo registrar el reporte de Fox. No se guardaron filas parciales.' });
  } finally {
    db.release();
  }
}
