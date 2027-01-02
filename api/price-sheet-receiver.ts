import { Buffer } from 'node:buffer';

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import { claimSheetJob } from './price-sheet-jobs.ts';
import { stagePriceSheet, type SheetTab } from './price-sheet-sync.ts';

const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const maxBytes = 1024 * 1024;
const reply = (status: number, body: object = {}) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function receivePriceSheet(request: Request, connect: (() => Promise<PoolClient>) | null, secret?: string, sourceId?: string) {
  if (!secret || secret.length < 32 || !sourceId) return reply(503);
  if (request.method !== 'POST') return reply(405);
  const stamp = request.headers.get('x-listas-time') ?? '';
  const signature = request.headers.get('x-listas-signature') ?? '';
  if (!/^\d{13}$/.test(stamp) || Math.abs(Date.now()-Number(stamp)) > 60_000 ||
      !/^[\w-]{43}$/.test(signature)) return reply(401);
  if (!request.body || Number(request.headers.get('content-length')) > maxBytes) return reply(413);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      return reply(413);
    }
    chunks.push(value);
  }
  const body = Buffer.concat(chunks);
  const expected = createHmac('sha256',secret).update(stamp+'\n').update(body).digest();
  if (!timingSafeEqual(expected,Buffer.from(signature,'base64url'))) return reply(401);
  let payload;
  try { payload = JSON.parse(body.toString('utf8')); } catch { return reply(400); }
  if (!payload || payload.sourceId !== sourceId || typeof payload.leaseId !== 'string' ||
      !uuid.test(payload.leaseId)) return reply(400);
  if (payload.action === 'probe') {
    if (connect || Object.keys(payload).length !== 3) return reply(400);
    return reply(200,{probe:true});
  }
  if (!connect) return reply(503);
  if (payload.action !== 'claim' && (payload.action !== 'complete' ||
      typeof payload.jobId !== 'string' || !uuid.test(payload.jobId) ||
      !(payload.error === true || Array.isArray(payload.tabs)))) return reply(400);
  const hash = createHash('sha256').update(body).digest('hex');
  const db = await connect();
  try {
    await db.query('begin');
    if (payload.action === 'claim') {
      if (typeof payload.jobId !== 'string' || !uuid.test(payload.jobId)) {
        await db.query('rollback');
        return reply(400);
      }
      const job = await claimSheetJob(db,payload.leaseId,payload.jobId);
      await db.query('commit');
      return reply(200,{job,mode:'draft-only'});
    }
    const job = (await db.query(
      'select *,lease_until>clock_timestamp() as lease_valid from public.price_sheet_jobs where id=$1 for update',
      [payload.jobId],
    )).rows[0];
    if (!job || job.lease_id !== payload.leaseId || (!job.payload_hash && !job.lease_valid)) {
      await db.query('rollback');
      return reply(409);
    }
    if (job.payload_hash) {
      await db.query('commit');
      return reply(job.payload_hash === hash ? 200 : 409);
    }
    let results = null;
    let prepared = null;
    let message = null;
    await db.query('savepoint sheet_payload');
    try {
      if (payload.error === true || typeof payload.sheetTitle !== 'string' || !payload.sheetTitle.trim()) throw new Error();
      const tabs = payload.tabs as Array<SheetTab & { values?: unknown }>;
      if (tabs.length > 20 || tabs.some(tab => !tab || typeof tab.title !== 'string' ||
        (tab.hidden !== undefined && typeof tab.hidden !== 'boolean')) ||
        new Set(tabs.map(tab => tab.title)).size !== tabs.length) throw new Error();
      await db.query("select pg_advisory_xact_lock(hashtext('monthly-price-sheet'))");
      const staged = await stagePriceSheet(db,job.requested_by,sourceId,tabs,async tab => {
        const values = tabs.find(item => item.title === tab.title)?.values;
        if (!Array.isArray(values) || values.some(row => !Array.isArray(row))) return undefined;
        return values;
      },payload.sheetTitle,job.requires_backup === true);
      results = staged.map(({brand,status,message}) => ({brand,status,message}));
      if (job.requires_backup) prepared = staged.flatMap(item => item.prepared ? [item.prepared] : []);
      if (results.some(result => result.status === 'error' || result.status === 'indeterminate')) {
        await db.query('rollback to savepoint sheet_payload');
        results = results.map(result => result.status === 'pending_review' ? { ...result, status: 'error' } : result);
        message = 'Una marca no superó la validación. Se conservaron todas las listas vigentes.';
      }
    } catch {
      await db.query('rollback to savepoint sheet_payload');
      message = payload.error === true && payload.deliveryRejected === true
        ? 'Google inició la actualización, pero el receptor rechazó la firma de la entrega. Se conservaron las listas vigentes.'
        : 'No se pudo leer o validar la fuente. Se conservaron las listas vigentes.';
    }
    if (job.requires_backup && !message && prepared?.length) {
      await db.query(`update public.price_sheet_jobs set state='running',lease_until=null,
        payload_hash=$2,results=$3,prepared_batch=$4 where id=$1`,
        [job.id,hash,JSON.stringify(results),JSON.stringify(prepared)]);
      await db.query('commit');
      return reply(200);
    }
    await db.query(`update public.price_sheet_jobs set state=$2, finished_at=clock_timestamp(),
      lease_until=null,payload_hash=$3,results=$4,message=$5 where id=$1`,
      [job.id,message?'error':'success',hash,results && JSON.stringify(results),message]);
    await db.query('commit');
    return reply(200);
  } catch {
    await db.query('rollback');
    return reply(503);
  } finally { db.release(); }
}
