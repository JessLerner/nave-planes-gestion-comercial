import { databasePool } from './lib/database';
type Req = { method?: string; headers?: Record<string, string | string[] | undefined>; body?: Record<string, unknown>; query?: Record<string, unknown> };
type Res = { status: (n: number) => Res; json: (x: unknown) => Res };
const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');
const text = (value: unknown) => String(value ?? '').trim();
async function identity(req: Req) {
  const header = req.headers?.authorization, token = Array.isArray(header) ? header[0] : header;
  if (!token?.startsWith('Bearer ') || !process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) return null;
  const response = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, { headers: { Authorization: token, apikey: process.env.SUPABASE_ANON_KEY } });
  return response.ok ? ((await response.json() as { id?: string }).id || null) : null;
}
async function allowed(db: any, id: string, user: string) {
  const result = await db.query(`select 1 from public.staff_departure_notices n join public.profiles p on p.id=$2 where n.id=$1 and (n.reported_by=$2 or (n.status::text<>'BORRADOR' and (p.role in('direccion','admin','rrhh') or (p.role='gerente' and n.supervisor_staff_id in(with recursive h as(select id from public.staff_members where id=p.staff_member_id union select child.id from public.staff_members child join h parent on child.responsible_staff_id=parent.id)select id from h)))))`, [id, user]);
  return result.rowCount > 0;
}
export default async function handler(req: Req, res: Res) {
  const user = await identity(req);
  if (!user) return res.status(401).json({ success: false, message: 'Sesión no válida.' });
  const db = await pool.connect();
  try {
    const id = text(req.method === 'GET' ? req.query?.notice_id : req.body?.notice_id);
    if (!id || !await allowed(db, id, user)) return res.status(403).json({ success: false, message: 'No autorizado.' });
    if (req.method === 'GET') {
      const rows = await db.query('select original_filename,content_type,size_bytes,storage_path,uploaded_at from public.staff_departure_notice_documents where notice_id=$1', [id]);
      // A failed registration can outlive the browser. Only the draft author
      // may recover their own latest upload, never a superseded attachment.
      const pending = await db.query(`select o.name storage_path, o.metadata->>'mimetype' content_type,
          o.metadata->>'size' size_bytes
        from public.staff_departure_notices n
        join storage.objects o on o.bucket_id='rrhh-legajos'
          and o.name like 'departures/' || n.id::text || '/telegrama-%'
        left join public.staff_departure_notice_documents d on d.notice_id=n.id
        where n.id=$1 and n.reported_by=$2 and n.status::text='BORRADOR'
          and o.owner_id=$2::uuid::text
          and (d.notice_id is null or (o.created_at>d.uploaded_at and o.name<>d.storage_path))
        order by o.created_at desc, o.name desc limit 1`, [id,user]);
      const item = pending.rows[0];
      const filename = item?.storage_path.split('/')[2]?.match(/^telegrama-[0-9]+-([a-zA-Z0-9._-]+)$/)?.[1];
      const size = Number(item?.size_bytes);
      const recoverable = filename && item.storage_path.split('/').length===3 &&
        ['application/pdf','image/jpeg','image/png'].includes(item.content_type) &&
        Number.isInteger(size) && size>0 && size<=10485760;
      return res.status(200).json({ success: true, data: rows.rows,
        pending: recoverable ? {...item,original_filename:filename,size_bytes:size} : undefined });
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false, message: 'Método no permitido.' });
    const path = text(req.body?.storage_path), name = text(req.body?.original_filename), type = text(req.body?.content_type), size = Number(req.body?.size_bytes);
    if (!path.startsWith(`departures/${id}/`) || !name || !['application/pdf', 'image/jpeg', 'image/png'].includes(type) || !Number.isInteger(size) || size < 1 || size > 10485760) return res.status(400).json({ success: false, message: 'Documento inválido.' });
    await db.query('begin');
    const editable = await db.query(`select 1 from public.staff_departure_notices where id=$1 and reported_by=$2 and status::text in('BORRADOR','PENDIENTE_REVISION','OBSERVADO') for update`, [id, user]);
    if (!editable.rowCount) throw new Error('Sólo el supervisor solicitante puede adjuntar el documento.');
    const object = await db.query(`select id from storage.objects where bucket_id=$1 and name=$2 and metadata->>'mimetype'=$3 and metadata->>'size'=$4`, ['rrhh-legajos', path, type, String(size)]);
    if (!object.rowCount) throw new Error('El archivo privado no existe o sus datos no coinciden.');
    await db.query(`insert into public.staff_departure_notice_documents(notice_id,storage_path,original_filename,content_type,size_bytes,uploaded_by)values($1,$2,$3,$4,$5,$6)on conflict(notice_id)do update set storage_path=excluded.storage_path,original_filename=excluded.original_filename,content_type=excluded.content_type,size_bytes=excluded.size_bytes,uploaded_by=excluded.uploaded_by,uploaded_at=now()`, [id, path, name, type, size, user]);
    await db.query('commit');
    return res.status(200).json({ success: true });
  } catch (error) {
    await db.query('rollback').catch(() => undefined);
    return res.status(400).json({ success: false, message: error instanceof Error && !('code' in error) ? error.message : 'No se pudo guardar el documento.' });
  } finally { db.release(); }
}
