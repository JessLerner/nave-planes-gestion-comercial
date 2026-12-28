import { createHash, timingSafeEqual } from 'node:crypto';
import { databasePool } from './lib/database';
import type { ApiRequest, ApiResponse } from './lib/http';
import { parseFoxLeadReport } from '../src/services/fox/parseFoxLeadReport';
import { importFoxReport } from './fox-leads-import';

const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');
const attemptIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BASE64_LENGTH = 12 * 1024 * 1024;

function authorizeDevice(req: ApiRequest): string | null {
  const header = req.headers?.authorization;
  const match = typeof header === 'string' && /^FoxConnector ([a-z0-9_-]{3,48})\.([A-Za-z0-9_-]{43})$/.exec(header);
  if (!match) return null;
  const [, device, token] = match;
  try {
    const devices: unknown = JSON.parse(process.env.FOX_CONNECTOR_DEVICES || '{}');
    if (!devices || typeof devices !== 'object' || !Object.hasOwn(devices, device)) return null;
    const digest = (devices as Record<string, unknown>)[device];
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/i.test(digest)) return null;
    return timingSafeEqual(createHash('sha256').update(token).digest(), Buffer.from(digest, 'hex')) ? device : null;
  } catch {
    return null;
  }
}

export default async function handler(req: ApiRequest, res: ApiResponse) {
  const deviceId = authorizeDevice(req);
  if (!deviceId) return res.status(401).json({ success: false, message: 'La autorización de este conector no es válida.' });
  if (req.method === 'GET') {
    const { attemptId, autoDay, legacyExtractedAt, periodStart, periodEnd } = req.query ?? {};
    // A pending 0.2.7 import used the cut's exact metadata instead of an attempt ID.
    // Resolve only a committed, matching full report and return its receipt.
    if (legacyExtractedAt !== undefined) {
      if (typeof legacyExtractedAt !== 'string' || legacyExtractedAt.length > 40 ||
          !Number.isFinite(Date.parse(legacyExtractedAt)) ||
          typeof periodStart !== 'string' || !dayPattern.test(periodStart) ||
          typeof periodEnd !== 'string' || !dayPattern.test(periodEnd) ||
          (autoDay !== undefined && (typeof autoDay !== 'string' || !dayPattern.test(autoDay)))) {
        return res.status(400).json({ success: false, message: 'Datos del comprobante anterior inválidos.' });
      }
      const found = await pool.query(`
        select id as "runId", stored_rows as stored, created_at as "importedAt"
        from public.fox_import_runs
        where status='completed' and stored_rows>0 and summary->>'via'='full_report'
          and summary->>'extractedAt'=$1 and period_start::text=$2 and period_end::text=$3
          and summary->>'autoDay' is not distinct from $4::text
        limit 2
      `, [new Date(legacyExtractedAt).toISOString(), periodStart, periodEnd, autoDay ?? null]);
      const verified = found.rows.length === 1;
      return res.status(200).json({ success: true, found: verified, ...(verified ? found.rows[0] : {}) });
    }
    if (attemptId === undefined && autoDay === undefined) return res.status(200).json({ success: true });
    if (typeof attemptId !== 'string' || !attemptIdPattern.test(attemptId) ||
        typeof autoDay !== 'string' || !dayPattern.test(autoDay)) {
      return res.status(400).json({ success: false, message: 'Comprobante inválido.' });
    }
    const found = await pool.query(`
      select id as "runId", stored_rows as stored, created_at as "importedAt",
        coalesce(summary->>'connectorDevice'=$1 and summary->>'connectorAttempt'=$2,false) as owned
      from public.fox_import_runs
      where status='completed' and stored_rows>0 and summary->>'via'='full_report' and summary->>'autoDay'=$3
      order by owned desc, created_at, id limit 1
    `, [deviceId, attemptId, autoDay]);
    const receipt = found.rows[0];
    if (!receipt) return res.status(200).json({ success: true, found: false });
    const { owned, ...result } = receipt;
    return res.status(200).json({ success: true, found: true, ...result, alreadyCovered: !owned });
  }
  if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Método no permitido.' });

  const { base64, attemptId, autoDay, periodStart, periodEnd, extractedAt } = (req.body ?? {}) as Record<string, unknown>;
  if (typeof attemptId !== 'string' || !attemptIdPattern.test(attemptId) ||
      typeof autoDay !== 'string' || !dayPattern.test(autoDay) ||
      typeof base64 !== 'string' || !base64.length || base64.length > MAX_BASE64_LENGTH) {
    return res.status(400).json({ success: false, message: 'Reporte o identificador de intento inválido.' });
  }

  let preview: Awaited<ReturnType<typeof parseFoxLeadReport>>;
  const fileName = 'reporte-fox.xls';
  try {
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    preview = await parseFoxLeadReport(new File([bytes], fileName));
  } catch {
    return res.status(400).json({ success: false, message: 'No se pudo leer el reporte de Fox.' });
  }
  if (preview.invalidRows > 0) return res.status(400).json({ success: false, message: 'El reporte contiene filas inválidas.' });
  return importFoxReport({ ...req, body: {
    snapshotDate: periodEnd, periodStart, periodEnd, extractedAt,
    fileName, fileHash: preview.sha256, leads: preview.rows, autoDay, reportMode: 'official_month',
  } }, res, { deviceId, attemptId });
}
