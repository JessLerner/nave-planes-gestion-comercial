-- A payroll entry may be employed but outside the operational roster.
alter table public.staff_members
  add column roster_incomplete_reason text,
  add column roster_sells_in_own_team boolean not null default false;

-- Keep the deployed authorization guards and the privileges on this function.
do $migration$
declare
  definition text := pg_get_functiondef('public.rebuild_roster_projections_from_legajos()'::regprocedure);
  profile_filter constant text := 'where[[:space:]]+profile[.]staff_member_id[[:space:]]*=[[:space:]]*staff[.]id';
  seller_role constant text := 'role[.]creates_seller_record';
  seller_team constant text := 'supervisor_staff_id[[:space:]]*=[[:space:]]*staff[.]responsible_staff_id';
  manager_roles constant text := '''gerente''::public.app_role,[[:space:]]*''admin''::public.app_role';
  participant_active constant text := '\m(staff|supervisor|resource|ancestor)[.]active\M';
  seller_end constant text := 'termination_date[[:space:]]*=[[:space:]]*coalesce\(termination_date,[[:space:]]*current_date\)';
begin
  if regexp_count(definition, profile_filter, 1, 'i') <> 1
    or regexp_count(definition, seller_role, 1, 'i') <> 3
    or regexp_count(definition, seller_team, 1, 'i') <> 2
    or regexp_count(definition, manager_roles, 1, 'i') <> 2
    or regexp_count(definition, participant_active, 1, 'i') < 8
    or regexp_count(definition, seller_end, 1, 'i') <> 1
    or strpos(definition, 'nave.roster_preserve_profiles') <> 0 then
    raise exception 'Unexpected Legajos projection definition; review it before installing roster updates';
  end if;
  definition := regexp_replace(definition, profile_filter,
    'where current_setting(''nave.roster_preserve_profiles'', true) is distinct from ''true'' and profile.staff_member_id = staff.id', 'i');
  definition := regexp_replace(definition, participant_active,
    '(\1.active and \1.roster_incomplete_reason is null)', 'gi');
  definition := regexp_replace(definition, manager_roles,
    '''gerente''::public.app_role, ''admin''::public.app_role, ''direccion''::public.app_role', 'gi');
  definition := regexp_replace(definition, seller_role,
    '(role.creates_seller_record or (role.app_role_mapping = ''supervisor''::public.app_role and staff.roster_sells_in_own_team))', 'gi');
  definition := regexp_replace(definition, seller_team,
    'supervisor_staff_id = case when role.app_role_mapping = ''supervisor''::public.app_role and staff.roster_sells_in_own_team then staff.id else staff.responsible_staff_id end', 'gi');
  definition := regexp_replace(definition, seller_end,
    'termination_date = case when exists (select 1 from public.staff_members member where member.id = projection.staff_member_id and member.active and member.roster_incomplete_reason is not null) then termination_date else coalesce(termination_date, current_date) end', 'i');
  execute definition;
end;
$migration$;
