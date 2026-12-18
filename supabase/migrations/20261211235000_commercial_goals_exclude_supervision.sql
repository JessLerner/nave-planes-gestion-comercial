-- Narrow prospective individual goal eligibility while keeping the function ACL and revision data.
create or replace function naveplan_private.commercial_goal_scope(p_actor uuid)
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
  join public.hr_roles job on job.id = staff.role_id and job.active and job.creates_seller_record
    and job.app_role_mapping::text is distinct from 'supervisor'
  cross join (values ('assigned_seller'), ('suggested_seller')) k(kind)
  where staff.roster_incomplete_reason is null and (a.role in ('admin','direccion') or a.linked and (
    (a.role = 'gerente' and staff.effective_manager_staff_id = a.staff_member_id)
    or (a.role = 'supervisor' and a.staff_member_id = t.supervisor_staff_id and a.team_id = t.team_id
      and exists (select 1 from supervisor_tree s where s.staff_id = staff.id))
  ));
$$;
