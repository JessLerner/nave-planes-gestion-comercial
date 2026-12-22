-- Avoid locking every team and seller when a different staff member changes.
-- Preserve the installed function, ACLs, hierarchy, role rules and termination dates.
do $migration$
declare
  original text := pg_get_functiondef('public.rebuild_roster_projections_from_legajos()'::regprocedure);
  candidate text := original;
  anchor text;
  predicate text;
begin
  for anchor, predicate in values
    ('where team.supervisor_staff_id = supervisor.id',
     $cond$(team.name, team.manager_staff_id, team.active, team.is_sales_team)
       is distinct from (supervisor.full_name, supervisor.effective_manager_staff_id, true, true)$cond$),
    ('where team.supervisor_staff_id is not null',
     $cond$(team.active, team.is_sales_team) is distinct from (false, false)$cond$),
    ('where projection.staff_member_id = staff.id',
     $cond$(projection.full_name, projection.team_id, projection.active, projection.dni, projection.legajo, projection.employment_type)
       is distinct from (staff.full_name, team.id, true, staff.dni, staff.legajo, staff.employment_type)$cond$),
    ('where projection.staff_member_id is not null',
     $cond$projection.active is distinct from false or
       (projection.termination_date is null and not exists (
         select 1 from public.staff_members incomplete
         where incomplete.id = projection.staff_member_id and incomplete.active
           and incomplete.roster_incomplete_reason is not null
       ))$cond$)
  loop
    -- Match only the top-level UPDATE predicates, never the INSERT NOT EXISTS tests.
    anchor := chr(10) || '  ' || anchor;
    if array_length(string_to_array(candidate, anchor), 1) is distinct from 2 then
      raise exception 'Unexpected Legajos projection definition at %', anchor;
    end if;
    candidate := replace(candidate, anchor,
      anchor || chr(10) || '    /* rev08-start */ and (' || predicate || ') /* rev08-end */');
  end loop;
  if position('/* rev08-start */' in original) > 0
     or position('staff.roster_sells_in_own_team' in original) = 0
     or position('nave.roster_preserve_profiles' in original) = 0 then
    raise exception 'Review installed Legajos function before applying the projection optimization';
  end if;
  execute candidate;
end
$migration$;
