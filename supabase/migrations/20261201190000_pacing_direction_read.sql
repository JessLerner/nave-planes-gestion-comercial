-- Dirección sees the same cross-team Pacing read scope as Administración.
-- Keep all other organizational operations and function grants unchanged.
do $migration$
declare
  definition text := pg_get_functiondef('public.organizational_access_context_self(text,date)'::regprocedure);
  global_rule constant text := $rule$v_global := v_actor.role in ('admin', 'rrhh');$rule$;
  pacing_rule constant text := $rule$when 'pacing.read' then v_actor.role in ('admin', 'rrhh', 'gerente', 'supervisor') and (v_actor.role in ('admin', 'rrhh') or v_actor.staff_member_id is not null)$rule$;
begin
  if strpos(definition, global_rule) = 0 or strpos(definition, pacing_rule) = 0 then
    raise exception 'Unexpected organizational access contract for Dirección/Pacing';
  end if;
  definition := replace(definition, global_rule,
    $rule$v_global := v_actor.role in ('admin', 'rrhh') or (p_operation = 'pacing.read' and v_actor.role = 'direccion');$rule$);
  definition := replace(definition, pacing_rule,
    $rule$when 'pacing.read' then v_global or (v_actor.role in ('gerente', 'supervisor') and v_actor.staff_member_id is not null)$rule$);
  execute definition;
end;
$migration$;
