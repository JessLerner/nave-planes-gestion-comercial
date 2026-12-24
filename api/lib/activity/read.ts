import type { Pool, PoolClient } from 'pg';
import { actions, canViewActivity, modules, roles, states, type PresenceRow } from '../../../src/types/activity';
import { descriptions, moduleNames, pageSize, type ActivityPage, type ActivityQuery } from '../../../src/types/activity-view';
import type { ApiRequest } from '../http';
import { checkScoringSession } from '../scoring-auth';

export type Identity = Pick<PresenceRow,'userId'|'name'|'role'|'managerStaffId'|'teamId'>;
type Viewer = {role:PresenceRow['role']; staffId:string|null};
export type LoadPresence = (tx:PoolClient, viewer:Viewer, identities:Identity[], now:string)=>Promise<PresenceRow[]>;

function parse(raw:ApiRequest['query']):ActivityQuery|null {
  const q = raw ?? {};
  if (Object.values(q).some(value=>typeof value!=='string')) return null;
  const page = Number(q.page ?? 1);
  if (!Number.isSafeInteger(page) || page<1 || page>100000 || !['events','presence'].includes(String(q.view))) return null;
  for (const [key,values] of Object.entries({role:roles,action:actions,module:modules,state:states})) {
    if (q[key]!==undefined && !(values as readonly string[]).includes(String(q[key]))) return null;
  }
  for (const value of [q.userId,q.managerStaffId,q.teamId]) {
    if (value!==undefined && !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(String(value))) return null;
  }
  for (const value of [q.from,q.until]) {
    if (value!==undefined && (!Number.isFinite(Date.parse(String(value))) ||
        new Date(String(value)).toISOString()!==value)) return null;
  }
  if ((q.search?.length??0)>100 || (q.from && q.until && q.from>=q.until)) return null;
  return {...q,page} as ActivityQuery;
}

// The route must emit Cache-Control: private, no-store. No caller-supplied viewer.
export async function readActivity(req:ApiRequest,pool:Pool,loadPresence:LoadPresence) {
  if (req.method!=='GET') return {status:405};
  const session = await checkScoringSession(req);
  if (session.status!==200) return session;
  const query = parse(req.query);
  if (!query) return {status:400};
  const tx = await pool.connect();
  try {
    await tx.query('begin isolation level repeatable read read only');
    const viewer = (await tx.query(`
      select p.role, p.staff_member_id from public.profiles p
      left join public.staff_members s on s.id=p.staff_member_id and s.active
      left join public.hr_roles r on r.id=s.role_id and r.active and r.app_role_mapping=p.role
      where p.id=$1 and (r.id is not null or
        (p.staff_member_id is null and p.role in ('admin','direccion'))) and now() is not null`,[session.id])).rows[0];
    if (!viewer || !canViewActivity(viewer.role) || (viewer.role==='gerente' && !viewer.staff_member_id)) {
      await tx.query('rollback');
      return {status:403};
    }
    const data = await dashboard(tx,{role:viewer.role,staffId:viewer.staff_member_id},query,loadPresence);
    await tx.query('commit');
    return {status:200,data};
  } catch {
    await tx.query('rollback');
    return {status:503};
  } finally {
    tx.release();
  }
}

async function dashboard(tx:PoolClient,viewer:Viewer,q:ActivityQuery,load:LoadPresence):Promise<ActivityPage> {
  const manager = viewer.role==='gerente'?viewer.staffId:null;
  const timestamp = new Date().toISOString();
  const identities = (await tx.query<Identity & {manager:string|null;team:string|null}>(`
    select p.id "userId",p.full_name as name,p.role,
      m.id "managerStaffId",m.full_name manager,t.id "teamId",t.name team
    from public.profiles p
    left join public.staff_members s on s.id=p.staff_member_id and s.active
    left join public.staff_members m on m.id=case when p.role='gerente' then s.id else s.effective_manager_staff_id end
    left join public.teams t on t.id=p.team_id and t.active
      and ($1::uuid is null or t.manager_staff_id=$1)
    where (p.staff_member_id is null or s.id is not null)
      and ($1::uuid is null or m.id=$1) order by p.full_name,p.id`,[manager])).rows;
  const options = {users:new Map<string,string>(),managers:new Map<string,string>(),teams:new Map<string,string>()};
  const index = new Map(identities.map(person=>[person.userId,person]));
  for (const person of identities) {
    options.users.set(person.userId,person.name);
    if (person.managerStaffId && person.manager) options.managers.set(person.managerStaffId,person.manager);
    if (person.teamId && person.team) options.teams.set(person.teamId,person.team);
  }
  const counts = {online:0,idle:0,offline:0,events:0};
  const people:ActivityPage['people'] = [];
  for (const row of await load(tx,viewer,identities,timestamp)) {
    const identity = index.get(row.userId);
    if (!identity || !states.includes(row.state)) continue;
    index.delete(row.userId);
    counts[row.state]++;
    if ((!q.state || row.state===q.state) && (!q.role || identity.role===q.role) &&
        (!q.managerStaffId || q.managerStaffId===identity.managerStaffId) && (!q.teamId || q.teamId===identity.teamId)) {
      const {state,startedAt,lastActivityAt,disconnectedAt} = row;
      people.push({...identity,state,startedAt,lastActivityAt,disconnectedAt});
    }
  }
  people.sort((a,b)=>a.name.localeCompare(b.name,'es') || a.userId.localeCompare(b.userId));
  const base = `from naveplan_private.activity_events e
    left join public.profiles p on p.id=e.actor_id
    left join public.staff_members m on m.id=e.manager_staff_id
    left join public.teams t on t.id=e.team_id
    where ($1::uuid is null or (e.manager_staff_id=$1 and
      (e.team_id is null or (t.active and t.manager_staff_id=$1))))`;
  counts.events = Number((await tx.query('select count(*) '+base,[manager])).rows[0].count);
  let total = people.length;
  let events:ActivityPage['events'] = [];
  const offset = (q.page-1)*pageSize;
  if (q.view==='events') {
    const params:unknown[] = [manager];
    let filtered = base;
    for (const [predicate,value] of [
      ['e.actor_id=',q.userId],['e.actor_role=',q.role],['e.module=',q.module],['e.action=',q.action],
      ['e.manager_staff_id=',q.managerStaffId],['e.team_id=',q.teamId],['e.occurred_at>=',q.from],['e.occurred_at<',q.until]
    ]) {
      if (value) filtered += ' and '+predicate+'$'+params.push(value);
    }
    if (q.search?.trim()) {
      const term = params.push(q.search.trim());
      const labels = params.push(JSON.stringify(descriptions));
      const areas = params.push(JSON.stringify(moduleNames));
      filtered += ` and strpos(lower(concat_ws(' ',p.full_name,m.full_name,t.name,
        $${labels}::jsonb->>e.action,$${areas}::jsonb->>e.module,
        case when e.actor_id is null then 'Automático' end)),lower($${term}::text))>0`;
    }
    total = params.length===1 ? counts.events : Number((await tx.query('select count(*) '+filtered,params)).rows[0].count);
    events = (await tx.query(`select e.occurred_at "occurredAt",e.module,e.action,e.actor_role role,e.result,
      case when e.actor_id is null then 'Automático' else coalesce(p.full_name,'Cuenta retirada') end as name,
      m.full_name manager,t.name team,case when $1::uuid is null then e.changes end changes
      ${filtered} order by e.occurred_at desc,e.event_id desc limit ${pageSize} offset ${offset}`,params)).rows;
  }
  const list = (values:Map<string,string>)=>Array.from(values,([id,name])=>({id,name})).sort((a,b)=>a.name.localeCompare(b.name,'es'));
  return {timestamp,counts,total,page:q.page,events,people:q.view==='presence'?people.slice(offset,offset+pageSize):[],
    options:{users:list(options.users),managers:list(options.managers),teams:list(options.teams)}};
}
