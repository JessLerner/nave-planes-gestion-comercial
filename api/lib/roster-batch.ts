import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { deactivateStaff } from './deactivate-staff';
import { approvedPlan, blockedRows, operation } from './roster-approval';
import { digest } from './read-roster-preview';
import { ReviewError } from './confirm-roster';
import { planRosterBatch, type BatchMember, type BatchRow } from './roster-batch-plan';
import type { Role } from './roster-preview';

const stale = () => new ReviewError(409, 'Cambió el archivo o la nómina. Volvé a revisar el resumen.');


export async function reviewRosterBatch(db: Pick<PoolClient, 'query'>, actor: string, rows: BatchRow[],
  fileHash: string, confirmation?: string, approvals?: unknown, manual = false) {
  const sourceName = manual ? 'Alta manual de Legajos' : 'ESTRUCTURA RRHH ACTIVA OK';
  if (manual && rows.length !== 1) throw new ReviewError(400, 'Se admite un único legajo nuevo.');
  await db.query(confirmation ? 'begin' : 'begin isolation level repeatable read read only');
  try {
    const assertAccess = async () => {
      const allowed = await db.query(manual ? "select 1 from public.profiles where id=$1 and role='admin'" : `select 1 from public.profiles p
        join naveplan_private.platform_owner o on o.profile_id=p.id where p.id=$1 and p.role='admin'`, [actor]);
      if (!allowed.rowCount) throw new ReviewError(403, 'Actualizar nómina requiere Administración General.');
    };
    await assertAccess();
    if (confirmation) {
      // Serialize changes and recheck access after acquiring the locks.
      await db.query("set local lock_timeout = '5s'");
      await db.query('lock table public.staff_members, public.profiles, public.teams, public.sellers, public.hr_roles, public.hr_role_source_labels, public.staff_departure_notices, naveplan_private.platform_owner in share row exclusive mode');
      await assertAccess();
    }

    const members = (await db.query<BatchMember>(`select s.id, s.full_name as name, s.dni::text, s.legajo, s.employment_type as nomina,
      exists(select 1 from public.staff_departure_notices n where n.staff_member_id=s.id
        and n.status in ('PENDIENTE_REVISION','OBSERVADO')) as notice,
      s.active, s.role_id as role, s.area_id as area, s.responsible_staff_id as parent, s.effective_manager_staff_id as manager,
      s.effective_manager_source='manual' as manual, coalesce(s.is_coaching,false) as coaching, coalesce(s.is_freelance,false) as freelance,
      exists(select 1 from public.profiles p where p.staff_member_id=s.id) as linked,
      exists(select 1 from public.profiles p where p.staff_member_id=s.id and p.role::text not in ('gerente','supervisor','vendedor')) as protected,
      (select seller.team_id from public.sellers seller where seller.staff_member_id=s.id order by seller.id limit 1) as team,
      s.roster_incomplete_reason as incomplete, s.roster_sells_in_own_team as "ownTeamSales", s.updated_at::text as revision
      from public.staff_members s order by s.id`)).rows;
    const roles = (await db.query<Role>(`select r.id,r.name,r.area_id as "areaId",r.app_role_mapping as mapping,
      r.creates_seller_record as seller,l.source_label as alias from public.hr_roles r
      left join public.hr_role_source_labels l on l.role_id=r.id where r.active order by r.id,l.source_label`)).rows;
    const review = planRosterBatch(rows, members, roles);
    const { summary } = review;
    if (manual) {
      summary.protected = summary.departures = 0;
      if (review.entries[0]?.member) summary.errors.push({ line: rows[0].line, message: 'El DNI ya existe. Revisá el Legajo vigente.' });
    }
    const token = digest([actor, manual, fileHash, rows, members, roles, summary]);
    if (!confirmation) {
      const blocked = blockedRows(review,members);
      const options = members.flatMap(m => {
        const role = roles.find(r => r.id === m.role);
        return m.active && !m.incomplete && role && !role.seller ? [{
          value: '@' + m.id, label: [m.name, role.name, m.nomina, m.legajo].filter(Boolean).join(' · '),
          manager: ['admin','gerente','direccion'].includes(role.mapping),
        }] : [];
      });
      const label = (key: string | null) => {
        if (!key) return '—';
        const source = review.entries.find(e => e.key === key);
        return source ? source.row.name + ' · fila ' + source.row.line : members.find(m => m.id === key)?.name;
      };
      const grouped = new Map<string,{ text:string; lines:number[] }>();
      for (const entry of review.changes) {
        const m=entry.member;
        if (blocked.has(entry.row.line) || !m?.active || entry.incomplete || m.incomplete || m.name!==entry.row.name ||
            m.ownTeamSales!==entry.ownTeamSales || m.freelance!==entry.freelance ||
            m.area!==entry.role?.areaId || m.role!==entry.role?.id || m.manual!==entry.manual ||
            summary.errors.some(err=>!err.line || err.line===entry.row.line)) continue;
        const renumber = m.legajo!==entry.legajo;
        if (m.parent===entry.parent && m.manager===entry.manager) {
          // Each number belongs to its own verified DNI. Group the operation, never the value.
          if (renumber && !/^\d+$/.test(entry.legajo ?? '')) continue;
          if (entry.coaching && !m.coaching) continue;
          const leavingCoaching=m.coaching && !entry.coaching;
          const key=JSON.stringify(['contract',m.nomina,entry.row.nomina,renumber,leavingCoaching]);
          const text=[
            m.nomina!==entry.row.nomina ? (m.nomina||'Sin modalidad')+' → '+entry.row.nomina : entry.row.nomina,
            renumber ? 'Asignar a cada persona su número de legajo del Excel' : 'Conservar números de legajo',
            leavingCoaching ? 'Sale de Coaching' : '',
          ].filter(Boolean).join(' · ');
          const group=grouped.get(key) ?? {text,lines:[] as number[]};
          group.lines.push(entry.row.line);
          grouped.set(key,group);
          continue;
        }
        if (m.linked || entry.manual || renumber || m.coaching!==entry.coaching || m.nomina!==entry.row.nomina) continue;
        const differences=[];
        const oldName=(id:string|null)=>members.find(x=>x.id===id)?.name ?? 'Sin asignar';
        if (m.parent!==entry.parent) differences.push('Responsable de '+oldName(m.parent)+' a '+label(entry.parent));
        if (m.manager!==entry.manager) differences.push('Gerencia de '+oldName(m.manager)+' a '+label(entry.manager));
        if (!differences.length) continue;
        const key=JSON.stringify([m.parent!==entry.parent?[m.parent,entry.parent]:null,
          m.manager!==entry.manager?[m.manager,entry.manager]:null]);
        const group=grouped.get(key) ?? {text:differences.join(' · '),lines:[] as number[]};
        group.lines.push(entry.row.line);
        grouped.set(key,group);
      }
      const differences = (e:typeof review.changes[number]) => {
        const m=e.member;
        if (!m || e.incomplete) return [];
        const result:string[]=[];
        const changed=(name:string, before:unknown, after:unknown)=>{
          if (before!==after) result.push(name+' · '+(before??'—')+' → '+(after??'—'));
        };
        changed('Nombre',m.name,e.row.name);
        changed('Legajo',m.legajo,e.legajo);
        changed('Modalidad',m.nomina,e.row.nomina);
        if (m.role!==e.role?.id) changed('Cargo',roles.find(r=>r.id===m.role)?.name,e.role?.name);
        if (m.parent!==e.parent) changed('Responsable',members.find(x=>x.id===m.parent)?.name,label(e.parent));
        if (m.manager!==e.manager) changed('Gerencia',members.find(x=>x.id===m.manager)?.name,label(e.manager));
        if (m.area!==e.role?.areaId) result.push('Cambio de área según el cargo');
        if (m.incomplete) result.push('Legajo completado');
        if (m.coaching!==e.coaching) result.push(e.coaching?'Entra en Coaching':'Sale de Coaching');
        if (m.freelance!==e.freelance) result.push(e.freelance?'Pasa a freelance':'Deja de ser freelance');
        if (m.ownTeamSales!==e.ownTeamSales) result.push(e.ownTeamSales?'Vende en equipo propio':'Deja de vender en equipo propio');
        return result;
      };
      const byId = new Map(review.entries.map(e=>[e.key,e]));
      const saved = new Map(members.map(m=>[m.id,m]));
      function approvalKey(entry:typeof review.entries[number]) {
        const chain = new Map<string,unknown>();
        const queue = [entry.key];
        while(queue.length) {
          const key = queue.pop()!;
          if(chain.has(key)) continue;
          const node = byId.get(key) ?? saved.get(key);
          chain.set(key,node);
          if(node?.parent) queue.push(node.parent);
          if(node?.manager) queue.push(node.manager);
        }
        return digest([actor,manual,fileHash,[...chain]]);
      }
      const proposals = review.changes.filter(e => !manual || !e.member).map(e => ({
        line: e.row.line, blocked:blocked.get(e.row.line), approvalKey:approvalKey(e), differences:differences(e), name: e.row.name, action: operation(e), manual: e.manual,
        parent: label(e.parent), manager: label(e.manager), legajo: e.legajo,
        previous: e.member && [e.member.name, e.member.nomina, e.member.legajo, roles.find(r => r.id === e.member.role)?.name,
          members.find(m => m.id === e.member.parent)?.name, members.find(m => m.id === e.member.manager)?.name].filter(Boolean).join(' · '),
      }));
      const absences = manual ? [] : review.departures.map(m => ({
        id: m.id, label: [m.name, m.nomina, m.legajo].filter(Boolean).join(' · '),
        blocked: !m.dni || m.linked || !!m.notice,
      }));
      return { summary, token, options, proposals, absences, references:review.references,
        groups:[...grouped.values()].filter(g=>g.lines.length>1), categories: [...new Set(roles.map(r => r.name))] };
    }
    if (confirmation !== token) throw stale();
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date());
    const plan = approvedPlan(review, members, approvals, manual, today);
    if (plan.departures.length && (await db.query(`select 1 from public.sellers s
      join jsonb_to_recordset($1::jsonb) as d(id uuid,date date) on d.id=s.staff_member_id
      where s.active and s.hire_date > d.date limit 1`,[JSON.stringify(plan.departures.map(({id,date})=>({id,date})))])).rowCount) {
      throw new ReviewError(400, 'La fecha de baja no puede ser anterior al ingreso del vendedor.');
    }
    const profileFingerprint = async () => (await db.query<{ value: string }>(
      'select md5(coalesce(string_agg(to_jsonb(p)::text, chr(10) order by p.id),\'\')) as value from public.profiles p'
    )).rows[0].value;
    const before = await profileFingerprint();

    const ids = new Map(plan.changes.filter(entry => !entry.member).map(entry => [entry.key, randomUUID()]));
    const resolveId = (key: string | null) => key && (ids.get(key) ?? key);
    const changes = plan.changes.map(entry => ({
      id: resolveId(entry.key), new: !entry.member, name: entry.row.name, dni: entry.dni,
      legajo: entry.legajo, nomina: entry.row.nomina || null, role: entry.role?.id ?? null, area: entry.role?.areaId ?? null,
      parent: resolveId(entry.parent), manager: resolveId(entry.manager), manual: entry.manual,
      coaching: entry.coaching, freelance: entry.freelance, incomplete: entry.incomplete, "ownTeamSales": entry.ownTeamSales,
    }));
    const payload = JSON.stringify(changes);
    const affected = [...changes.map(c => c.id), ...plan.departures.map(d => d.id)];
    const untouched = async () => (await db.query<{value: string}>(`select md5(coalesce(string_agg(
      jsonb_build_array(id,active,role_id,area_id,responsible_staff_id,effective_manager_staff_id,
        effective_manager_source, (select jsonb_agg(jsonb_build_array(s.id,s.active,s.team_id,s.termination_date) order by s.id)
          from public.sellers s where s.staff_member_id=staff_members.id))::text, ',' order by id),'')) as value
      from public.staff_members where not (id=any($1::uuid[]))`, [affected])).rows[0].value;
    const priorHierarchy = await untouched();
    await db.query("select set_config('nave.roster_rebuild_deferred', 'true', true)");
    // Create every identity before resolving foreign keys, including new parents.
    await db.query(`insert into public.staff_members
      (id,full_name,dni,legajo,employment_type,active,role_id,area_id,is_coaching,is_freelance,source_label)
      select id,name,dni,legajo,nomina,true,role,area,coaching,freelance,$2
      from jsonb_to_recordset($1::jsonb) as r(id uuid,"new" boolean,name text,dni text,legajo text,nomina text,
        role uuid,area uuid,coaching boolean,freelance boolean) where r."new"`, [payload, sourceName]);
    await db.query(`update public.staff_members s set full_name=r.name,legajo=r.legajo,employment_type=r.nomina,
      active=true,role_id=r.role,area_id=r.area,is_coaching=r.coaching,is_freelance=r.freelance,
      responsible_staff_id=r.parent,effective_manager_staff_id=r.manager,
      roster_incomplete_reason=r.incomplete,roster_sells_in_own_team=r."ownTeamSales",
      effective_manager_source=(case when r.manual then 'manual' else 'inherited' end)::public.manager_assignment_source,
      deactivated_at=case when not s.active then null else s.deactivated_at end,
      deactivation_type=case when not s.active then null else s.deactivation_type end,
      deactivation_reason=case when not s.active then null else s.deactivation_reason end,updated_at=now()
      from jsonb_to_recordset($1::jsonb) as r(id uuid,name text,legajo text,nomina text,role uuid,area uuid,
        coaching boolean,freelance boolean,parent uuid,manager uuid,manual boolean,incomplete text,"ownTeamSales" boolean) where s.id=r.id`, [payload]);

    const departingSellers = await db.query<{id:string; staff:string}>(`select id, staff_member_id as staff from public.sellers
      where active and staff_member_id=any($1::uuid[])`, [plan.departures.map(d => d.id)]);
    for (const departure of plan.departures) {
      await deactivateStaff(db, departure.id, actor, departure.date, departure.reason);
    }
    await db.query("select set_config('nave.roster_preserve_profiles', 'true', true)");
    await db.query('select public.rebuild_roster_projections_from_legajos()');
    if (priorHierarchy !== await untouched()) {
      throw new ReviewError(409, 'La operación alteraría la jerarquía de Legajos sin aprobación. Se revirtió el lote.');
    }
    for (const departure of plan.departures) {
      await db.query('update public.sellers set termination_date=$2::date where id=any($1::uuid[]) and not active',
        [departingSellers.rows.filter(s => s.staff === departure.id).map(s => s.id), departure.date]);
    }
    const reactivated = plan.changes.filter(entry => entry.member && !entry.member.active).map(entry => entry.member!.id);
    if (reactivated.length) {
      await db.query('update public.sellers set termination_date=null where active and staff_member_id=any($1::uuid[])', [reactivated]);
    }
    if (before !== await profileFingerprint()) {
      throw new ReviewError(409, 'La proyección intentó modificar cuentas de acceso. Se revirtió el lote.');
    }
    const audit = plan.changes.map(entry => ({
      id: resolveId(entry.key),
      action: entry.member ? 'updated' : 'created',
      event: entry.member && entry.role?.seller && entry.member.parent !== resolveId(entry.parent) ? 'seller_transfer' : 'roster_batch',
      previous: entry.member ? {
        incomplete: entry.member.incomplete,
        active: entry.member.active, role_id: entry.member.role, supervisor_staff_id: entry.member.parent,
        manager_staff_id: entry.member.manager, manager_source: entry.member.manual ? 'manual' : 'inherited', team_id: entry.member.team,
      } : null,
    }));
    await db.query(`insert into public.roster_change_log(entity_type,entity_id,action,before_value,after_value,changed_by)
      select 'staff_member', s.id, r.action,
        case when r.previous is null then null else r.previous || jsonb_build_object('event',r.event) end,
        jsonb_build_object('event',r.event,'active',s.active,'role_id',s.role_id,
          'incomplete',s.roster_incomplete_reason,'supervisor_staff_id',s.responsible_staff_id,'manager_staff_id',s.effective_manager_staff_id,'manager_source',s.effective_manager_source,
          'team_id',(select seller.team_id from public.sellers seller where seller.staff_member_id=s.id order by seller.id limit 1)),$2
      from jsonb_to_recordset($1::jsonb) r(id uuid,action text,event text,previous jsonb)
      join public.staff_members s on s.id=r.id`, [JSON.stringify(audit), actor]);
    await db.query(`insert into public.hr_import_runs(source_name,status,received_rows,summary,created_by)
      values($1,'applied',$2,$3::jsonb,$4)`, [sourceName, rows.length, JSON.stringify({
      mode: manual ? 'manual' : 'approved', fileHash,
      applied: plan.changes.map(e => ({ line: e.row.line, action: operation(e), id: resolveId(e.key) })),
      departures: plan.departures.map(({ id, date }) => ({ id, date })),
    }), actor]);
    await db.query('commit');
    return { summary, token, saved:plan.changes.length, terminated:plan.departures.length };
  } catch (error) {
    if (confirmation) await db.query('rollback');
    if (['40001', '40P01', '55P03', '23505'].includes((error as { code?: string }).code ?? '')) throw stale();
    throw error;
  } finally {
    if (!confirmation) await db.query('rollback');
  }
}
