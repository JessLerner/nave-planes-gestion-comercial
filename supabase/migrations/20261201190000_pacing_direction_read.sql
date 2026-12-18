-- Admit Dirección in Pacing on bases that still use 043's original role checks.
-- 048 already admits Dirección in those checks. Preserve its policy and grants.
do $migration$
declare
  definition text := pg_get_functiondef('public.organizational_access_context_self(text,date)'::regprocedure);
  original_global constant text := $rule$v_global := v_actor.role in ('admin', 'rrhh');$rule$;
  original_read constant text := $rule$when 'pacing.read' then v_actor.role in ('admin', 'rrhh', 'gerente', 'supervisor') and (v_actor.role in ('admin', 'rrhh') or v_actor.staff_member_id is not null)$rule$;
  owner_global constant text := $rule$v_global := v_actor.role in ('admin', 'direccion', 'rrhh');$rule$;
  owner_read constant text := $rule$when 'pacing.read' then v_actor.role in ('admin', 'direccion', 'rrhh', 'gerente', 'supervisor') and (v_actor.role in ('admin', 'direccion', 'rrhh') or v_actor.staff_member_id is not null)$rule$;
begin
  if strpos(definition, owner_global) > 0 and strpos(definition, owner_read) > 0 then
    return;
  end if;
  if strpos(definition, original_global) = 0 or strpos(definition, original_read) = 0 then
    raise exception 'Unexpected organizational access contract for Dirección/Pacing';
  end if;
  definition := replace(definition, original_global,
    $rule$v_global := v_actor.role in ('admin', 'rrhh') or (p_operation = 'pacing.read' and v_actor.role = 'direccion');$rule$);
  definition := replace(definition, original_read,
    $rule$when 'pacing.read' then v_global or (v_actor.role in ('gerente', 'supervisor') and v_actor.staff_member_id is not null)$rule$);
  execute definition;
end;
$migration$;
