import { databasePool } from './lib/database';
import { departureNoticeSendError, type DepartureStaffCondition } from './lib/departure-notice-policy';

type Req = { method?: string; headers?: Record<string, string | string[] | undefined>; body?: Record<string, unknown> };
type Res = { status: (n: number) => Res; json: (x: unknown) => Res };
const pool = databasePool(process.env.POSTGRES_URL || process.env.DATABASE_URL || '');
const text = (value: unknown) => String(value ?? '').trim();
async function identity(req: Req) {
  const header = req.headers?.authorization;
  const token = Array.isArray(header) ? header[0] : header;
  if (!token?.startsWith('Bearer ') || !process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) return null;
  const response = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, { headers: { Authorization: token, apikey: process.env.SUPABASE_ANON_KEY } });
  return response.ok ? ((await response.json() as { id?: string }).id || null) : null;
}
function scope(role: string, staffId: string | null, user: string) {
  if (['admin', 'direccion', 'rrhh'].includes(role)) return { where: "n.status::text <> 'BORRADOR'", values: [] as string[] };
  if (role === 'supervisor') return { where: 'n.reported_by=$1', values: [user] };
  if (role === 'gerente') return { where: "n.status::text <> 'BORRADOR' and n.supervisor_staff_id in (with recursive h as(select id from public.staff_members where id=$1 union select child.id from public.staff_members child join h parent on child.responsible_staff_id=parent.id) select id from h)", values: [staffId || user] };
  return { where: 'false', values: [] as string[] };
}
export default async function handler(req: Req, res: Res) {
  const user = await identity(req);
  if (!user) return res.status(401).json({ success: false, message: 'Sesión no válida.' });
  const db = await pool.connect();
  try {
    const profile = (await db.query<{ role: string; staff_member_id: string | null }>('select role,staff_member_id from public.profiles where id=$1', [user])).rows[0];
    if (!profile) return res.status(403).json({ success: false, message: 'Sin perfil operativo.' });
    if (req.method === 'GET') {
      const visible = scope(profile.role, profile.staff_member_id, user);
      const rows = await db.query(`select n.*,staff.full_name staff_member_name,supervisor.full_name supervisor_name,manager.full_name manager_name,reviewer.full_name reviewer_name,(select count(*)::int from public.staff_departure_notice_documents d where d.notice_id=n.id) documents_count from public.staff_departure_notices n join public.staff_members staff on staff.id=n.staff_member_id join public.staff_members supervisor on supervisor.id=n.supervisor_staff_id left join public.staff_members manager on manager.id=n.manager_staff_id left join public.profiles reviewer on reviewer.id=n.reviewed_by where ${visible.where} order by (n.status='PENDIENTE_REVISION') desc,n.created_at desc`, visible.values);
      return res.status(200).json({ success: true, data: rows.rows });
    }
    if (req.method !== 'POST' || profile.role !== 'supervisor' || !profile.staff_member_id) return res.status(403).json({ success: false, message: 'Sólo Supervisión puede informar avisos.' });
    const action = text(req.body?.action), id = text(req.body?.id);
    if (!['save', 'submit'].includes(action)) return res.status(400).json({ success: false, message: 'Indicá si querés guardar o enviar el aviso.' });
    await db.query('begin');
    if (action === 'submit') {
      const found = await db.query<DepartureStaffCondition & { staff_member_id: string; has_document: boolean }>(`select n.staff_member_id,s.legajo,s.is_coaching,s.is_freelance,s.administrative_status,exists(select 1 from public.staff_departure_notice_documents d join storage.objects o on o.bucket_id='rrhh-legajos' and o.name=d.storage_path where d.notice_id=n.id) has_document from public.staff_departure_notices n join public.staff_members s on s.id=n.staff_member_id where n.id=$1 and n.reported_by=$2 and n.status::text='BORRADOR' and s.active for update of n,s`, [id, user]);
      const item = found.rows[0];
      if (!item) throw new Error('El borrador no está disponible para enviar.');
      const permitted = await db.query(`with recursive h as (select id from public.staff_members where id=$1 union select child.id from public.staff_members child join h parent on child.responsible_staff_id=parent.id) select 1 from h where id=$2`, [profile.staff_member_id, item.staff_member_id]);
      if (!permitted.rowCount) throw new Error('El recurso ya no pertenece a tu estructura.');
      const problem = departureNoticeSendError(item, item.has_document);
      if (problem) throw new Error(problem);
      await db.query(`update public.staff_departure_notices set status='PENDIENTE_REVISION',received_at=now(),updated_at=now() where id=$1`, [id]);
      await db.query('commit');
      return res.status(200).json({ success: true });
    }
    const staffId = text(req.body?.staff_member_id), reason = text(req.body?.reason), date = text(req.body?.reported_departure_date), observations = text(req.body?.observations) || null, justification = text(req.body?.administrative_justification) || null;
    if (!staffId || !date || !['RENUNCIA', 'DESVINCULACION_EMPRESA', 'ABANDONO_INFORMADO', 'FINALIZACION_CONTRATO', 'OTRO'].includes(reason)) throw new Error('Completá recurso, motivo y fecha informada.');
    const target = await db.query<{ responsible_staff_id: string | null; effective_manager_staff_id: string | null }>(`with recursive h as(select id from public.staff_members where id=$1 union select child.id from public.staff_members child join h parent on child.responsible_staff_id=parent.id) select staff.responsible_staff_id,staff.effective_manager_staff_id from public.staff_members staff where staff.id=$2 and staff.active and staff.id in(select id from h)`, [profile.staff_member_id, staffId]);
    if (!target.rowCount) throw new Error('Sólo podés informar recursos activos de tu estructura.');
    if (id) {
      const updated = await db.query(`update public.staff_departure_notices set reason=$3::public.staff_departure_notice_reason,reported_departure_date=$4::date,observations=$5,administrative_justification=$6,updated_at=now() where id=$1 and reported_by=$2 and staff_member_id=$7 and status::text='BORRADOR' returning *`, [id, user, reason, date, observations, justification, staffId]);
      if (!updated.rowCount) throw new Error('El borrador no está disponible para editar.');
      await db.query('commit');
      return res.status(200).json({ success: true, data: updated.rows[0] });
    }
    await db.query('select pg_advisory_xact_lock(hashtext($1))', [staffId]);
    const previous = await db.query<{ episode_number: number }>('select episode_number from public.staff_departure_notices where staff_member_id=$1 order by episode_number desc limit 1', [staffId]);
    const episode = (previous.rows[0]?.episode_number || 0) + 1;
    if (episode > 1 && !justification) throw new Error('Este recurso ya tiene un aviso registrado. Indicá la justificación administrativa del nuevo episodio.');
    const created = await db.query(`insert into public.staff_departure_notices(staff_member_id,supervisor_staff_id,manager_staff_id,status,reason,reported_departure_date,observations,episode_number,administrative_justification,reported_by) values($1,$2,$3,'BORRADOR',$4::public.staff_departure_notice_reason,$5::date,$6,$7,$8,$9) returning *`, [staffId, target.rows[0].responsible_staff_id || profile.staff_member_id, target.rows[0].effective_manager_staff_id, reason, date, observations, episode, justification, user]);
    await db.query('commit');
    return res.status(201).json({ success: true, data: created.rows[0] });
  } catch (error) {
    await db.query('rollback').catch(() => undefined);
    return res.status(400).json({ success: false, message: error instanceof Error && !('code' in error) ? error.message : 'No se pudo registrar el aviso.' });
  } finally { db.release(); }
}
