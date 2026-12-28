import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';

const source = 'app_control_operaciones:id_ventas';
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const aliasKey = (s: string) => s.trim().toLowerCase();
export type RecordRow = { id: string; date: string; alias: string; team: string };
type Person = { id: string; name: string; legajo: string; team: string };
type Hint = { fingerprint: string; candidate?: string; reason?: string };
type Link = { alias: string; start: string; end: string | null; staff: string | null; kind: string };
type Choice = { key: string; staffId: string };
type Input = { period: string; choices: Choice[] };
type ReviewStatus = 'pending' | 'proposed' | 'confirmed' | 'blocked';
const reasons: Record<string, string> = {
  sin_antecedente: 'Sin equivalencia anterior. Verificá el Legajo.',
  equipo_sin_corrob: 'Revisá el equipo de origen antes de elegir.',
  catalogo_sin_corrob: 'Verificá el vendedor y el equipo con Administración.',
};
export class ReviewConflict extends Error {}

export function validInput(body: unknown): body is Input {
  if (!body || typeof body !== 'object') return false;
  const { period, choices } = body as Input;
  return Object.keys(body).length === 2 && typeof period === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(period)
    && Array.isArray(choices) && choices.length > 0 && choices.length <= 200
    && choices.every(c => c && typeof c === 'object' && Object.keys(c).length === 2
      && typeof c.key === 'string' && /^[0-9a-f]{64}$/.test(c.key) && typeof c.staffId === 'string' && uuid.test(c.staffId))
    && new Set(choices.map(c => c.key)).size === choices.length;
}

function monthRange(period: string) {
  const end = new Date(period+'-01T00:00:00Z');
  end.setUTCMonth(end.getUTCMonth()+1, 0);
  return { start: period+'-01', end: end.toISOString().slice(0,10) };
}

// The private preview contains fingerprints, never assignments. Only reuse a
// hint for the same sale, month, seller and source team in the live export.
export function fingerprint(row: RecordRow) {
  return digest([row.id.toLowerCase(),row.date,aliasKey(row.alias),aliasKey(row.team)].join('\u001f'));
}

export function buildReview(records: RecordRow[], roster: Person[], hints: Hint[], links: Link[]) {
  const groups = new Map<string, RecordRow[]>();
  const seen = new Set<string>();
  for (const r of records) {
    if (!uuid.test(r.id) || seen.has(r.id) || !r.alias.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) throw new ReviewConflict();
    seen.add(r.id);
    const key = r.date.slice(0,7)+'|'+aliasKey(r.alias);
    const group = groups.get(key) ?? [];
    group.push(r);
    groups.set(key,group);
  }
  const index = new Map(hints.map(h => [h.fingerprint,h]));
  const active = new Map(roster.map(s => [digest(s.id),s.id]));
  const rosterVersion = digest(JSON.stringify(roster));
  return [...groups.values()].map(group => {
    const dates = group.map(r=>r.date).sort();
    const period = dates[0].slice(0,7);
    const { start, end } = monthRange(period);
    const alias = group[0].alias.trim();
    const teams = [...new Set(group.map(r=>r.team.trim()).filter(Boolean))].sort();
    const keys = group.map(fingerprint).sort();
    const current = links.filter(l=>aliasKey(l.alias)===aliasKey(alias) && l.start<=end && (!l.end || l.end>=start));
    const proposed = keys.map(k=>index.get(k));
    const candidate = proposed[0]?.candidate;
    let staffId: string | null = null;
    let status: ReviewStatus = 'pending';
    let reason: string | null = null;
    if (current.length) {
      const first=current[0];
      if (current.length===1 && first.kind==='plan' && first.staff && first.start<=start && (!first.end || first.end>=end)) {
        staffId = first.staff;
        status='confirmed';
        if (!roster.some(p=>p.id===staffId)) reason='El Legajo confirmado ya no figura en la nómina activa.';
      } else {
        status='blocked';
        reason='Existe una clasificación o vigencia que se superpone. Revisá la referencia antes de continuar.';
      }
    } else if (teams.length>1) {
      status='blocked';
      reason='El mismo nombre figura en varios equipos de origen. Requiere conciliación.';
    } else if (candidate && proposed.every(p=>p?.candidate===candidate) && active.has(candidate)) {
      staffId=active.get(candidate)!;
      status='proposed';
    } else {
      const code=proposed.find(p=>p?.reason)?.reason;
      reason = (code && reasons[code]) || 'Elegí el Legajo después de corroborar la identidad.';
    }
    const key=digest(JSON.stringify([period,keys,rosterVersion,status,staffId]));
    return { key,period,alias,teams,count:group.length,firstDate:dates[0],lastDate:dates.at(-1)!,staffId,status,reason };
  }).sort((a,b)=>a.alias.localeCompare(b.alias,'es'));
}

export function decisionsFor(input: Input, rows: ReturnType<typeof buildReview>, roster: Person[]) {
  const { start,end } = monthRange(input.period);
  return input.choices.map(choice=>{
    const row = rows.find(r=>r.key===choice.key);
    if (!row || row.period!==input.period || !['proposed','pending'].includes(row.status) ||
        !roster.some(p=>p.id===choice.staffId)) throw new ReviewConflict();
    return { id:randomUUID(), source_key:source,
      source_identity_key:'mes:'+input.period+':'+digest(aliasKey(row.alias)),
      source_name:row.alias,classification:'plan',staff_member_id:choice.staffId,
      historical_team_id:null,valid_from:start,valid_until:end,evidence_ref:'review:'+row.key };
  });
}

export async function reviewTransaction(db: PoolClient, actor: string, records: RecordRow[], input?: Input) {
  await db.query('begin');
  try {
    await db.query("select set_config('request.jwt.claim.sub',$1,true)", [actor]);
    if (input) {
      await db.query("set local lock_timeout = '4s'");
      await db.query('select pg_advisory_xact_lock(11024,10)');
      await db.query('lock table public.seller_source_alias_approvals, public.seller_source_review_decisions in share row exclusive mode');
    }
    const role = await db.query("select id from public.profiles where id=$1 and role='admin' for share",[actor]);
    if (role.rowCount!==1) throw new ReviewConflict();
    const { rows: roster } = await db.query<Person>(`
      select staff.id, staff.full_name as name,
        coalesce(nullif(trim(staff.legajo::text),''),nullif(trim(s.legajo::text),''),'Sin número') as legajo,
        team.name as team
      from public.staff_members staff
      join public.hr_roles job on job.id=staff.role_id and job.active
      join public.sellers s on s.staff_member_id=staff.id and s.active
      join public.teams team on team.id=s.team_id and team.active and team.is_sales_team
      where staff.active and staff.roster_incomplete_reason is null
        and case when job.app_role_mapping='supervisor'
          then staff.roster_sells_in_own_team and team.supervisor_staff_id=staff.id
          else job.creates_seller_record end
        and not exists(select 1 from public.sellers other where other.staff_member_id=staff.id and other.id<>s.id)
      order by staff.full_name,staff.id
      ${input?'for share of s,staff,job,team':''}`);
    const hints=await db.query<Hint>(`
      select item->>'fingerprint' as fingerprint,item->>'candidate' as candidate,item->>'reason' as reason
      from public.seller_source_review_batches b cross join lateral jsonb_array_elements(b.decisions) item
      where b.label like 'Parte Diario · precotejo %' and item->>'kind'='review_hint_v1'
      order by b.staged_at,b.id`);
    const links=await db.query<Link>(`
      select source_name as alias,valid_from::text as start,valid_until::text as "end",staff_member_id as staff,'plan' as kind
      from public.seller_source_alias_approvals where source_key=$1
      union all
      select source_name,valid_from::text,valid_until::text,null,classification
      from public.seller_source_review_decisions where source_key=$1 and classification='convencional'`,[source]);
    const { rows: native } = await db.query<{ id: string; alias: string; team: string }>(`
      select receipt.sale_id::text as id, receipt.payload->>'vendedor' as alias, receipt.payload->>'equipoVenta' as team
      from public.parte_diario_submissions receipt
      join public.sales_operations sale on sale.id=receipt.operation_id and sale.seller_id=receipt.seller_id
        and sale.external_id='app_control_operaciones:id_ventas:' || receipt.sale_id::text
      where receipt.confirmed_at is not null and receipt.sale_id=any($1::uuid[])
    `, [records.map(record => record.id)]);
    const nativeById = new Map(native.map(row => [row.id, row]));
    const external = records.filter(record => {
      const row = nativeById.get(record.id);
      return !row || row.alias !== record.alias || row.team !== record.team;
    });
    const rows = buildReview(external,roster,hints.rows,links.rows);
    if (!input) {
      const historicalIds = rows.filter(row => row.status === 'confirmed' && row.staffId && !roster.some(person => person.id === row.staffId)).map(row => row.staffId);
      const { rows: historicalRoster } = await db.query<Person>(`
        select staff.id, staff.full_name as name, coalesce(nullif(trim(staff.legajo::text),''),'Sin número') as legajo,
          coalesce(team.name,'') as team
        from public.staff_members staff
        left join public.sellers seller on seller.staff_member_id=staff.id
        left join public.teams team on team.id=seller.team_id
        where staff.id=any($1::uuid[])
          and not exists(select 1 from public.sellers other where other.staff_member_id=staff.id and other.id<>seller.id)
      `, [historicalIds]);
      await db.query('commit');
      return { roster,historicalRoster,rows };
    }
    const decisions=decisionsFor(input,rows,roster);
    const batch=randomUUID();
    // Insert and confirm in one transaction. An unconfirmed selection never
    // becomes a separately confirmable batch if any validation fails.
    await db.query('insert into public.seller_source_review_batches(id,label,decisions) values($1,$2,$3::jsonb)',
      [batch,'Parte Diario · '+input.period,JSON.stringify(decisions)]);
    await db.query('select public.confirm_seller_source_review_batch($1::uuid)',[batch]);
    const saved=await db.query(`select count(*)::int as total from public.seller_source_review_decisions
      where decided_by=$1 and id=any($2::uuid[])`,[actor,decisions.map(d=>d.id)]);
    if(saved.rows[0].total!==decisions.length) throw new ReviewConflict();
    await db.query('commit');
    return { confirmed:decisions.length };
  } catch(error) {
    await db.query('rollback').catch(()=>undefined);
    throw error;
  }
}
