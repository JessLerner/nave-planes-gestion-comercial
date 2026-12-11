-- Sólo PostgreSQL descartable con 003 y atomic-store-proposal.sql aplicados.
-- Todas las identidades y filas son sintéticas; al finalizar se revierte.
begin;

create function pg_temp.synthetic_record(p_state text, p_version text default null, p_date text default '2026-12-01')
returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object(
    'sourceKey', 'scoring:fiat:synthetic-1', 'subscription', 'synthetic-1',
    'sheet', 'fixture', 'date', p_date, 'observedState', p_state,
    'expectedVersion', p_version, 'source', jsonb_build_object('SX', 'synthetic-1', 'ESTADO', p_state)
  ));
$$;

do $$
declare first_result jsonb; replay_result jsonb; second_result jsonb; v_run text; v_count integer;
begin
  if has_function_privilege('anon', 'public.commit_scoring_batch_candidate(text,text,jsonb)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.commit_scoring_batch_candidate(text,text,jsonb)', 'EXECUTE')
    or not has_function_privilege('service_role', 'public.commit_scoring_batch_candidate(text,text,jsonb)', 'EXECUTE') then
    raise exception 'unexpected RPC permissions';
  end if;
  if has_table_privilege('service_role', 'public.scoring_source_rows', 'INSERT')
    or has_table_privilege('service_role', 'public.scoring_source_rows', 'UPDATE')
    or has_table_privilege('service_role', 'public.scoring_source_rows', 'DELETE') then
    raise exception 'legacy role can still directly write snapshots';
  end if;

  first_result := public.commit_scoring_batch_candidate('synthetic-request-1', 'fiat', pg_temp.synthetic_record('PENDIENTE'));
  replay_result := public.commit_scoring_batch_candidate('synthetic-request-1', 'fiat', pg_temp.synthetic_record('PENDIENTE'));
  if first_result->>'runId' <> replay_result->>'runId' or replay_result->>'replayed' <> 'true' then raise exception 'retry is not idempotent'; end if;
  select count(*) into v_count from public.source_sync_runs;
  if v_count <> 1 then raise exception 'unexpected run count after replay'; end if;
  begin
    perform public.commit_scoring_batch_candidate('synthetic-request-1', 'fiat', pg_temp.synthetic_record('APROBADO'));
    raise exception 'request conflict was accepted';
  exception when invalid_parameter_value then null; end;

  v_run := first_result->>'runId';
  second_result := public.commit_scoring_batch_candidate('synthetic-request-2', 'fiat', pg_temp.synthetic_record('APROBADO', v_run));
  if second_result->>'replayed' <> 'false' then raise exception 'new version not saved'; end if;
  if (select subscription_number from public.scoring_source_rows limit 1) <> 'synthetic-1'
    or (select observed_category from public.scoring_source_rows limit 1) <> 'APROBADO' then raise exception 'SX or state not preserved'; end if;
  if (select count(*) from scoring_private.row_history) <> 2
    or (select previous_row->>'observed_category' from scoring_private.row_history where request_id = 'synthetic-request-2') <> 'PENDIENTE' then
    raise exception 'history missing';
  end if;
  begin
    perform public.commit_scoring_batch_candidate('synthetic-stale', 'fiat', pg_temp.synthetic_record('VENCIDA', v_run));
    raise exception 'stale update was accepted';
  exception when serialization_failure then null; end;

  begin
    perform public.commit_scoring_batch_candidate('synthetic-invalid', 'fiat', pg_temp.synthetic_record('INVALID', second_result->>'runId', '2026-02-30'));
    raise exception 'invalid date was accepted';
  exception when datetime_field_overflow then null; end;
  if (select count(*) from scoring_private.requests) <> 2
    or (select count(*) from public.source_sync_runs) <> 2
    or (select observed_category from public.scoring_source_rows limit 1) <> 'APROBADO' then
    raise exception 'failed transaction left partial changes';
  end if;
end;
$$;

rollback;

-- La invocación de servicio también se verifica con un rol real, no sólo grants.
begin;
set local role service_role;
select public.commit_scoring_batch_candidate('synthetic-service-role', 'fiat',
  '[{"sourceKey":"scoring:fiat:synthetic-2","subscription":"synthetic-2","sheet":"fixture","date":"2026-12-01","observedState":"PENDIENTE","expectedVersion":null,"source":{"SX":"synthetic-2"}}]'::jsonb);
rollback;
