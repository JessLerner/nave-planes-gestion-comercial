create schema if not exists naveplan_private;

create table naveplan_private.commercial_goal_revisions (
  id bigint generated always as identity primary key,
  period_id uuid not null references public.monthly_config(id) on delete restrict,
  period_end date not null,
  kind text not null check (kind in ('official_brand','ideal_team','assigned_seller','suggested_seller')),
  brand text not null check (brand in ('Peugeot','Fiat','Renault','Leapmotor','Jeep','Citroën')),
  recipient_id uuid not null,
  recipient_name text not null,
  team_id uuid,
  supervisor_staff_id uuid,
  manager_staff_id uuid,
  previous_value integer check (previous_value >= 0),
  value integer not null check (value >= 0),
  actor_id uuid not null,
  changed_at timestamptz not null default clock_timestamp(),
  check ((kind = 'official_brand') = (recipient_id = '00000000-0000-0000-0000-000000000000'::uuid))
);

create index commercial_goal_revisions_lookup
  on naveplan_private.commercial_goal_revisions(period_id, kind, brand, recipient_id, id desc);

alter table naveplan_private.commercial_goal_revisions enable row level security;
revoke all on naveplan_private.commercial_goal_revisions from public, anon, authenticated, service_role;

create function naveplan_private.keep_commercial_goal_history()
returns trigger language plpgsql
set search_path = pg_catalog
as $$
begin
  raise exception 'Las revisiones de objetivos son inmutables.' using errcode = '55000';
end;
$$;

revoke all on function naveplan_private.keep_commercial_goal_history() from public, anon, authenticated, service_role;
create trigger keep_commercial_goal_history
before update or delete on naveplan_private.commercial_goal_revisions
for each row execute function naveplan_private.keep_commercial_goal_history();
-- The Worker passes the identity verified with Supabase Auth. No client role may execute this helper.
create function naveplan_private.commercial_goal_scope(p_actor uuid)
returns table (kind text, recipient_id uuid, recipient_name text, team_id uuid,
  supervisor_staff_id uuid, manager_staff_id uuid, editable boolean)
language sql stable
set search_path = pg_catalog, public
as $$
  with recursive actor as (
    select p.role::text as role, p.staff_member_id, p.team_id,
      coalesce(staff.active and role.app_role_mapping = p.role, false) as linked
    from public.profiles p
    left join public.staff_members staff on staff.id = p.staff_member_id
    left join public.hr_roles role on role.id = staff.role_id
    where p.id = p_actor and p.role::text in ('admin','direccion','gerente','supervisor')
  ), supervisor_tree(staff_id) as (
    select a.staff_member_id from actor a where a.linked and a.role = 'supervisor'
    union
    select child.id from supervisor_tree parent
    join public.staff_members child on child.responsible_staff_id = parent.staff_id and child.active
  ), commercial_teams as (
    select t.id as team_id, t.name, s.id as supervisor_staff_id, s.effective_manager_staff_id as manager_staff_id
    from public.teams t
    join public.staff_members s on s.id = t.supervisor_staff_id and s.active
    join public.hr_roles role on role.id = s.role_id and role.app_role_mapping::text = 'supervisor'
    where t.active and t.is_sales_team
  )
  select 'official_brand', '00000000-0000-0000-0000-000000000000'::uuid, 'Marca', null::uuid, null::uuid,
    null::uuid, a.role in ('admin','direccion')
  from actor a where a.role in ('admin','direccion') or a.linked
  union all
  select 'ideal_team', t.team_id, t.name, t.team_id, t.supervisor_staff_id, t.manager_staff_id,
    a.role = 'gerente'
  from actor a cross join commercial_teams t
  where a.role in ('admin','direccion') or a.linked and (
    (a.role = 'gerente' and t.manager_staff_id = a.staff_member_id)
    or (a.role = 'supervisor' and a.staff_member_id = t.supervisor_staff_id and a.team_id = t.team_id)
  )
  union all
  select k.kind, seller.id, seller.full_name, t.team_id, t.supervisor_staff_id, staff.effective_manager_staff_id,
    (k.kind = 'assigned_seller' and a.role = 'supervisor') or (k.kind = 'suggested_seller' and a.role = 'gerente')
  from actor a cross join commercial_teams t
  join public.sellers seller on seller.team_id = t.team_id and seller.active
  join public.staff_members staff on staff.id = seller.staff_member_id and staff.active
  cross join (values ('assigned_seller'), ('suggested_seller')) k(kind)
  where a.role in ('admin','direccion') or a.linked and (
    (a.role = 'gerente' and staff.effective_manager_staff_id = a.staff_member_id)
    or (a.role = 'supervisor' and a.staff_member_id = t.supervisor_staff_id and a.team_id = t.team_id
      and exists (select 1 from supervisor_tree s where s.staff_id = staff.id))
  );
$$;

create function naveplan_private.write_commercial_goal(
  p_actor uuid, p_period uuid, p_kind text, p_brand text, p_recipient uuid,
  p_value integer, p_expected_revision bigint
) returns bigint
language plpgsql
set search_path = pg_catalog, public, naveplan_private
as $$
declare
  period public.monthly_config%rowtype;
  scope record;
  previous naveplan_private.commercial_goal_revisions%rowtype;
  saved bigint;
  now_argentina date;
begin
  select * into scope from naveplan_private.commercial_goal_scope(p_actor) s
    where s.kind = p_kind and s.recipient_id = p_recipient and s.editable;
  if not found then raise exception 'Objetivo fuera de tu alcance.' using errcode = '42501'; end if;

  -- Serialize revisions and recheck time after acquiring the lock.
  select * into period from public.monthly_config where id = p_period for update;
  if not found then raise exception 'Período inexistente.' using errcode = 'P0002'; end if;
  now_argentina := (clock_timestamp() at time zone 'America/Argentina/Buenos_Aires')::date;
  if now_argentina not between period.start_date and period.end_date or exists (
    select 1 from naveplan_private.commercial_goal_revisions r
    where r.period_id = p_period and r.period_end < now_argentina
  ) then raise exception 'El período está cerrado o todavía no comenzó.' using errcode = '55000'; end if;

  select * into scope from naveplan_private.commercial_goal_scope(p_actor) s
    where s.kind = p_kind and s.recipient_id = p_recipient and s.editable;
  if not found then raise exception 'Objetivo fuera de tu alcance.' using errcode = '42501'; end if;
  select * into previous from naveplan_private.commercial_goal_revisions r
    where r.period_id = p_period and r.kind = p_kind and r.brand = p_brand and r.recipient_id = p_recipient
    order by r.id desc limit 1;
  if previous.id is distinct from p_expected_revision
    then raise exception 'Otra sesión modificó el objetivo.' using errcode = '40001'; end if;
  if previous.id is not null and previous.value = p_value then return previous.id; end if;

  insert into naveplan_private.commercial_goal_revisions
    (period_id, period_end, kind, brand, recipient_id, recipient_name, team_id,
     supervisor_staff_id, manager_staff_id, previous_value, value, actor_id)
  values (p_period, period.end_date, p_kind, p_brand, p_recipient, scope.recipient_name, scope.team_id,
    scope.supervisor_staff_id, scope.manager_staff_id, previous.value, p_value, p_actor)
  returning id into saved;
  return saved;
end;
$$;

revoke all on function naveplan_private.commercial_goal_scope(uuid),
  naveplan_private.write_commercial_goal(uuid,uuid,text,text,uuid,integer,bigint)
  from public, anon, authenticated, service_role;
