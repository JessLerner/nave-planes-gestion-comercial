-- BORRADOR PARA REVISIÓN: no es una migración, no está integrado ni probado.
-- Coordinar esquema, retención y numeración con DEV antes de convertirlo en migración.
-- La prueba requiere PostgreSQL descartable; no ejecutar sobre datos reales.

create schema if not exists scoring_private;
revoke all on schema scoring_private from public, anon, authenticated;

create table scoring_private.requests (
  request_id text primary key,
  brand text not null,
  payload jsonb not null,
  run_id uuid not null references public.source_sync_runs(id),
  created_at timestamptz not null default now()
);

create table scoring_private.row_history (
  request_id text not null references scoring_private.requests(request_id),
  source_key text not null,
  previous_row jsonb,
  current_row jsonb not null,
  primary key (request_id, source_key)
);
revoke all on all tables in schema scoring_private from public, anon, authenticated;

-- CANDIDATE CUTOVER: el escritor heredado service_role no puede alterar el
-- espejo directamente. Verificar consumidores y poner la barrera del handler
-- antes de aplicar; service_role conserva ejecución de la función controlada.
revoke insert, update, delete on table public.scoring_source_rows from public, anon, authenticated, service_role;

-- Entry point reservado a service_role. Las verificaciones se repiten en la
-- frontera de base; no confiar solamente en el validador del productor.
create function public.commit_scoring_batch_candidate(p_request_id text, p_brand text, p_records jsonb)
returns jsonb language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_existing scoring_private.requests%rowtype;
  v_record jsonb;
  v_old public.scoring_source_rows%rowtype;
  v_new public.scoring_source_rows%rowtype;
  v_run uuid;
  v_count integer;
begin
  if p_request_id is null or length(trim(p_request_id)) = 0 or length(p_request_id) > 160
    or p_brand is null or length(trim(p_brand)) = 0 or p_brand <> lower(trim(p_brand))
    or jsonb_typeof(p_records) is distinct from 'array' then
    raise exception 'invalid_batch' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_records);
  if v_count < 1 or v_count > 5000 then raise exception 'invalid_batch' using errcode = '22023'; end if;

  -- Serializa la validación y escritura de una marca en esta transacción.
  perform pg_advisory_xact_lock(hashtextextended('scoring:' || p_brand, 0));
  select * into v_existing from scoring_private.requests where request_id = p_request_id;
  if found then
    if v_existing.brand <> p_brand or v_existing.payload <> p_records then
      raise exception 'request_id_conflict' using errcode = '22023';
    end if;
    return jsonb_build_object('runId', v_existing.run_id, 'stored', v_count, 'replayed', true);
  end if;

  if exists (select 1 from jsonb_array_elements(p_records) r
    where jsonb_typeof(r) <> 'object' or coalesce(trim(r->>'subscription'), '') = ''
      or coalesce(trim(r->>'sourceKey'), '') = '' or coalesce(trim(r->>'sheet'), '') = ''
      or coalesce(r->>'date', '') !~ '^\d{4}-\d{2}-\d{2}$'
      or not (r ? 'expectedVersion') or jsonb_typeof(r->'source') <> 'object')
    or (select count(distinct r->>'subscription') from jsonb_array_elements(p_records) r) <> v_count
    or (select count(distinct r->>'sourceKey') from jsonb_array_elements(p_records) r) <> v_count then
    raise exception 'invalid_or_duplicate_rows' using errcode = '22023';
  end if;

  -- Compare-and-swap: una segunda corrida basada en la misma versión se rechaza.
  for v_record in select value from jsonb_array_elements(p_records) loop
    if exists (select 1 from public.scoring_source_rows where source_key = v_record->>'sourceKey'
      and (brand <> p_brand or subscription_number <> v_record->>'subscription')) then
      raise exception 'stale_or_conflicting_identity' using errcode = '40001';
    end if;
    select * into v_old from public.scoring_source_rows
      where brand = p_brand and subscription_number = v_record->>'subscription' for update;
    if found then
      if v_old.source_key <> v_record->>'sourceKey' or v_old.latest_run_id is null
        or v_old.latest_run_id::text is distinct from v_record->>'expectedVersion' then
        raise exception 'stale_or_conflicting_identity' using errcode = '40001';
      end if;
    elsif v_record->>'expectedVersion' is not null then
      raise exception 'stale_or_conflicting_identity' using errcode = '40001';
    end if;
  end loop;

  insert into public.source_sync_runs(source_key, row_count, imported_by)
    values ('scoring:' || p_brand, v_count, 'atomic-scoring-candidate') returning id into v_run;
  insert into scoring_private.requests(request_id, brand, payload, run_id)
    values (p_request_id, p_brand, p_records, v_run);

  for v_record in select value from jsonb_array_elements(p_records) loop
    select * into v_old from public.scoring_source_rows
      where brand = p_brand and subscription_number = v_record->>'subscription';
    v_new := null;
    insert into public.scoring_source_rows(source_key, latest_run_id, brand, subscription_number,
      scoring_date, observed_category, client_name, seller_name, supervisor_name, administrator_name,
      rejection_reason_1, rejection_reason_2, approval_reason, cancellation_reason, comments, source_row, last_seen_at)
    values (v_record->>'sourceKey', v_run, p_brand, v_record->>'subscription',
      (v_record->>'date')::date, nullif(v_record->>'observedState', ''), nullif(v_record->>'clientName', ''),
      nullif(v_record->>'sellerName', ''), nullif(v_record->>'supervisorName', ''), nullif(v_record->>'administratorName', ''),
      nullif(v_record->>'rejectionReason1', ''), nullif(v_record->>'rejectionReason2', ''), nullif(v_record->>'approvalReason', ''),
      nullif(v_record->>'cancellationReason', ''), nullif(v_record->>'comments', ''), v_record->'source', now())
    on conflict (source_key) do update set latest_run_id = excluded.latest_run_id,
      scoring_date = excluded.scoring_date, observed_category = excluded.observed_category,
      client_name = excluded.client_name, seller_name = excluded.seller_name, supervisor_name = excluded.supervisor_name,
      administrator_name = excluded.administrator_name, rejection_reason_1 = excluded.rejection_reason_1,
      rejection_reason_2 = excluded.rejection_reason_2, approval_reason = excluded.approval_reason,
      cancellation_reason = excluded.cancellation_reason, comments = excluded.comments,
      source_row = excluded.source_row, last_seen_at = excluded.last_seen_at
    where public.scoring_source_rows.brand = excluded.brand
      and public.scoring_source_rows.subscription_number = excluded.subscription_number
    returning * into v_new;
    if v_new.id is null then raise exception 'stale_or_conflicting_identity' using errcode = '40001'; end if;
    insert into scoring_private.row_history(request_id, source_key, previous_row, current_row)
      values (p_request_id, v_record->>'sourceKey', case when v_old.id is null then null else to_jsonb(v_old) end, to_jsonb(v_new));
  end loop;
  return jsonb_build_object('runId', v_run, 'stored', v_count, 'replayed', false);
end;
$$;
revoke all on function public.commit_scoring_batch_candidate(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.commit_scoring_batch_candidate(text, text, jsonb) to service_role;
