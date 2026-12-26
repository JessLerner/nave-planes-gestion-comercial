import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import type { ScoringSourceRow } from '../../src/types';

type Actor = { id: string; role: string; staff_member_id: string | null };
type Link = { key: string; revision: number; target: string | null };
type Match = { key: string; revision: number; manual: boolean; target: string | null; name: string | null; team_id: string | null };

function reference(row: ScoringSourceRow) {
  const vendor = row.details?.VENDEDOR?.trim() || '';
  const key = createHash('sha256').update(JSON.stringify([
    row.brand, row.period, row.subscription_number, vendor,
  ])).digest('hex');
  return { key, vendor, period: row.period };
}

// La asignación manual no sobrevive a un cambio de cargo. El equipo se resuelve en cada lectura.
const targets = `
  with active as (
    select a.id, a.full_name, h.app_role_mapping::text as role, a.legajo
    from public.staff_members a join public.hr_roles h on h.id=a.role_id and h.active
    where a.active and now() is not null
  ), teams as (
    select t.id, t.supervisor_staff_id as sup, t.manager_staff_id as mgr
    from public.teams t join active u on u.id=t.supervisor_staff_id and u.role='supervisor'
    where t.active and t.is_sales_team
  ), targets as (
    select a.id, 'vendedor' as kind, t.sup, t.mgr, t.id as team_id from active a
    join public.sellers s on s.staff_member_id=a.id and s.active join teams t on t.id=s.team_id
    union all
    select sup, 'supervisor', sup, mgr, id from teams
    union all
    select id, 'gerente', null::uuid, id, null::uuid from active where role='gerente'
  ), choices as (
    select t.*, t.kind||':'||t.id::text as target,
      a.full_name||' · '||t.kind||coalesce(' · '||a.legajo::text,'') as name
    from targets t join active a on a.id=t.id
  )`;

// Sólo claves opacas y VENDEDOR entran en la consulta. Resolver homónimos antes de filtrar por equipo.
export const scopeSql = targets + `,
  requested as (
    select key, trim(regexp_replace(translate(lower(vendor),'áéíóúü','aeiouu'),'[[:space:],]+',' ','g')) label
    from jsonb_to_recordset($1::jsonb) as r(key text, vendor text)
  ), roster as (
    select id, trim(regexp_replace(translate(lower(full_name),'áéíóúü','aeiouu'),'[[:space:],]+',' ','g')) label
    from public.staff_members
  ), names as (
    select id,label from roster where label like '% %'
    union
    select m.id, a.word||' '||b.word from roster m
    cross join lateral unnest(string_to_array(m.label,' ')) with ordinality a(word,i)
    cross join lateral unnest(string_to_array(m.label,' ')) with ordinality b(word,i)
    where a.i<>b.i and length(a.word)>1 and length(b.word)>1 and a.word<>b.word
  ), unique_names as (
    select label,(array_agg(id))[1] id from names group by label having count(*)=1
  ), links as (
    select distinct on (split_part(source_identity_key,':',1))
      split_part(source_identity_key,':',1) as key, split_part(source_identity_key,':',2)::int as revision,
      staff_member_id, evidence_ref
    from public.seller_source_alias_approvals
    where source_key='scoring' and source_identity_key ~ '^[0-9a-f]{64}:[0-9]{1,9}$'
    order by 1,2 desc
  ), resolved as (
    select r.key, coalesce(l.revision,0) revision, coalesce(l.evidence_ref<>'unlink',false) manual,
      c.target,c.name,c.sup,c.mgr,c.team_id
    from requested r left join unique_names u on u.label=r.label
    left join links l on l.key=r.key
    left join choices c on c.target=case when l.evidence_ref<>'unlink'
      then l.evidence_ref||':'||l.staff_member_id::text else 'vendedor:'||u.id::text end
  ), actor as (
    select a.id from active a join public.profiles p on p.staff_member_id=a.id
    where p.id=$2 and p.role::text=$3 and a.role=$3 and a.id=$4
  )`;

export function parseLink(body: unknown): Link | undefined {
  const x = body as Link;
  if (!x || typeof x.key !== 'string' || !/^[a-f0-9]{64}$/.test(x.key) ||
      !Number.isSafeInteger(x.revision) || x.revision < 0 || x.revision >= 999999999 ||
      !(x.target === null || (typeof x.target === 'string' &&
        /^(vendedor|supervisor|gerente):[0-9a-f-]{36}$/.test(x.target)))) return;
  return x;
}

export async function scoringScope(db: Pool, rows: ScoringSourceRow[], actor: Actor, link?: Link) {
  const admin = actor.role === 'admin';
  const globalRead = admin || actor.role === 'direccion';
  const refs = rows.map(reference);
  const unique = new Map(refs.filter(r=>r.vendor && r.vendor.length<=250 && /^\d{4}-(0[1-9]|1[0-2])$/.test(r.period || ''))
    .map(r=>[r.key,r]));
  const args = [JSON.stringify(Array.from(unique.values(), ({key,vendor})=>({key,vendor}))), actor.id, actor.role, actor.staff_member_id];
  if (link) {
    const ref = unique.get(link.key);
    if (!admin || !ref) return { saved: false };
    // La revisión en la clave única impide dos confirmaciones simultáneas. Desvincular conserva la auditoría.
    const saved = await db.query(scopeSql + `
      insert into public.seller_source_alias_approvals
        (source_key,source_identity_key,source_name,staff_member_id,valid_from,valid_until,evidence_ref,approved_by)
      select 'scoring',r.key||':'||(r.revision+1)::text,$7,coalesce(c.id,l.staff_member_id),
        $8::date,($8::date+interval '1 month - 1 day')::date,coalesce(c.kind,'unlink'),$2
      from resolved r cross join actor a left join links l on l.key=r.key
      left join choices c on c.target=$9::text
      where $3='admin' and r.key=$5 and r.revision=$6::int and
        (($9::text is null and r.manual) or (c.id is not null and r.target is null and not r.manual))
      on conflict do nothing`, [...args,link.key,link.revision,ref.vendor,ref.period+'-01',link.target]);
    return { saved: saved.rowCount === 1 };
  }
  if (!unique.size) return { rows: globalRead ? rows : [] };
  const result = await db.query<Match>(scopeSql + `
    select key,revision,manual,target,name,team_id from resolved cross join actor a
    where $3 in ('admin','direccion') or ($3='supervisor' and sup=a.id) or ($3='gerente' and mgr=a.id)`,args);
  if (globalRead && result.rows.length !== unique.size) throw new Error('Scoring: alcance global no disponible');
  const visible = new Map(result.rows.map(m=>[m.key,m]));
  const authorizedRows = rows.flatMap<ScoringSourceRow>((row, i) => {
    const match = visible.get(refs[i].key);
    if (!match) return globalRead ? [row] : [];

    const { team_id, ...assignment } = match;
    const scopedRow = team_id ? { ...row, teamId: team_id } : row;
    if (actor.role === 'direccion' && !match.target && !match.manual) {
      return [{ ...scopedRow, unlinked: true }];
    }
    return [admin && (!match.target || match.manual) ? { ...scopedRow, assignment } : scopedRow];
  });

  if (!admin) return { rows: authorizedRows };
  const pending = result.rows.some(m=>!m.target && !m.manual);
  const choices = pending ? (await db.query<{target:string;name:string}>(targets +
    ' select target,name from choices order by name')).rows : [];
  return { choices, rows: authorizedRows };
}
