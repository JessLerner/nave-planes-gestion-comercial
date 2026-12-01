-- Approved source identities are independent of current seller/team projections.
create table public.seller_source_alias_approvals (
  source_key text not null check (btrim(source_key) <> ''),
  source_identity_key text not null check (btrim(source_identity_key) <> ''),
  source_name text not null check (btrim(source_name) <> ''),
  staff_member_id uuid not null references public.staff_members(id),
  valid_from date not null,
  valid_until date,
  evidence_ref text not null check (btrim(evidence_ref) <> ''),
  approved_by uuid not null references auth.users(id),
  approved_at timestamptz not null default now(),
  primary key (source_key, source_identity_key),
  check (valid_until is null or valid_until >= valid_from)
);

alter table public.seller_source_alias_approvals enable row level security;
revoke all on table public.seller_source_alias_approvals from public, anon, authenticated, service_role;
grant select, insert on table public.seller_source_alias_approvals to service_role;

-- Review metadata only. Historical sale rows remain in their originating system
-- until their source identity can be linked without fabricating a Plan seller.
create table public.seller_source_review_decisions (
  id uuid primary key default gen_random_uuid(),
  source_key text not null check (btrim(source_key) <> ''),
  source_identity_key text not null check (btrim(source_identity_key) <> ''),
  source_name text not null check (btrim(source_name) <> ''),
  classification text not null check (classification in ('plan', 'convencional', 'pending')),
  staff_member_id uuid references public.staff_members(id),
  historical_team_id uuid references public.teams(id),
  valid_from date not null,
  valid_until date not null,
  evidence_ref text not null check (btrim(evidence_ref) <> ''),
  decided_by uuid not null references auth.users(id),
  decided_at timestamptz not null default now(),
  check (valid_until >= valid_from),
  check ((classification = 'plan') = (staff_member_id is not null)),
  check (historical_team_id is null or classification = 'plan')
);

alter table public.seller_source_review_decisions enable row level security;
revoke all on table public.seller_source_review_decisions from public, anon, authenticated, service_role;
grant select on table public.seller_source_review_decisions to service_role;
grant select on table public.seller_source_review_decisions to authenticated;
create policy administration_reads_source_reviews
  on public.seller_source_review_decisions for select to authenticated
  using (public.current_app_role()::text = 'admin');

-- The authenticated app actor must reconfirm the original offline decision.
-- The original review is referenced as evidence, never used as a login credential.
create function public.confirm_seller_source_reviews(p_decisions jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  item record;
  saved_count integer := 0;
begin
  if actor is null or public.current_app_role()::text is distinct from 'admin' then
    raise exception 'source_review_forbidden' using errcode = '42501';
  end if;
  if jsonb_typeof(p_decisions) is distinct from 'array' then
    raise exception 'invalid_source_review_batch' using errcode = '22023';
  end if;
  if jsonb_array_length(p_decisions) not between 1 and 200 then
    raise exception 'invalid_source_review_batch' using errcode = '22023';
  end if;

  for item in
    select * from jsonb_to_recordset(p_decisions) as d(
      id uuid, source_key text, source_identity_key text, source_name text,
      classification text, staff_member_id uuid, historical_team_id uuid,
      valid_from date, valid_until date, evidence_ref text
    )
  loop
    insert into public.seller_source_review_decisions
      (id, source_key, source_identity_key, source_name, classification, staff_member_id,
       historical_team_id, valid_from, valid_until, evidence_ref, decided_by)
    values
      (item.id, item.source_key, item.source_identity_key, item.source_name, item.classification,
       item.staff_member_id, item.historical_team_id, item.valid_from, item.valid_until, item.evidence_ref, actor);
    saved_count := saved_count + 1;

    if item.classification = 'plan' then
      insert into public.seller_source_alias_approvals
        (source_key, source_identity_key, source_name, staff_member_id, valid_from,
         valid_until, evidence_ref, approved_by)
      values
        (item.source_key, item.source_identity_key, item.source_name, item.staff_member_id,
         item.valid_from, item.valid_until, item.evidence_ref, actor)
      on conflict (source_key, source_identity_key) do nothing;

      perform 1 from public.seller_source_alias_approvals approval
      where approval.source_key = item.source_key
        and approval.source_identity_key = item.source_identity_key
        and approval.staff_member_id = item.staff_member_id
        and approval.valid_from = item.valid_from
        and approval.valid_until = item.valid_until;
      if not found then
        raise exception 'source_approval_conflict' using errcode = '23505';
      end if;
    end if;
  end loop;

  return saved_count;
end;
$$;

revoke all on function public.confirm_seller_source_reviews(jsonb) from public, anon, authenticated, service_role;

-- The source label and the first projected team are audit data only.
alter table public.sales_operations add column source_team_name text;

create or replace function public.finish_app_control_sales(p_run uuid, p_rows jsonb, p_failure text default null)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  entry jsonb; sale jsonb; identity_key text; sx text; issue text;
  seller uuid; team uuid; operation_date date; operation uuid; failures integer := 0;
  origin constant text := 'app_control_operaciones:id_ventas';
begin
  perform 1 from public.source_sync_runs where id=p_run and source_key=origin and run_status='running' for update;
  if not found then raise exception 'invalid_run'; end if;
  if p_failure is not null then
    if p_failure not in ('producer_auth','producer_error','producer_http','invalid_contract','source_unavailable','invalid_redirect','invalid_endpoint','invalid_sale_batch','persistence_failed') then raise exception 'invalid_failure'; end if;
    insert into public.source_sync_errors(run_id,error_code,error_message) values(p_run,p_failure,'Exportación no procesada.');
    failures := 1;
  else
    -- Serialize imports, including differently ordered batches. Manual writes are protected by unique indexes.
    perform pg_advisory_xact_lock(11024,10);
    for entry in select value from jsonb_array_elements(p_rows) loop
      sale := entry->'sale';
      identity_key := origin || ':' || ((entry->>'id')::uuid)::text;
      sx := nullif(btrim(sale->>'subscriptionNumber'),'');
      issue := entry->>'code';
      if issue is null then
        begin
          operation_date := (sale->>'operationDate')::date;
          select s.id, s.team_id into strict seller,team
          from public.sellers s
          where exists (
            select 1 from public.seller_source_alias_approvals approval
            where approval.source_key=origin
              and approval.staff_member_id=s.staff_member_id
              and lower(btrim(approval.source_name))=lower(btrim(sale->>'sellerName'))
              and operation_date >= approval.valid_from
              and (approval.valid_until is null or operation_date <= approval.valid_until)
          )
          and not exists (
            select 1 from public.seller_source_review_decisions decision
            where decision.source_key=origin and decision.classification='convencional'
              and lower(btrim(decision.source_name))=lower(btrim(sale->>'sellerName'))
              and operation_date between decision.valid_from and decision.valid_until
          )
          for share of s;
          insert into public.sales_operations as existing
            (external_id,operation_date,client_name,brand,model,plan_type,cuota_1_value,total_collected,
             factory_account,used_car_flag,used_car_details,subscription_number,seller_id,team_id,lead_source,source_updated_at,source_sync_run_id,source_team_name)
          values(identity_key,(sale->>'operationDate')::date,sale->>'clientName',sale->>'brand',sale->>'model',sale->>'planType',
            (sale->>'cuota1Value')::numeric,(sale->>'totalCollected')::numeric,sale->>'factoryAccount',(sale->>'usedCarFlag')::boolean,
            nullif(sale->'usedCarDetails','null'::jsonb),sx,seller,team,sale->>'leadSource',now(),p_run,sale->>'teamName')
          on conflict(external_id) do update set
            subscription_number=coalesce(existing.subscription_number,excluded.subscription_number),
            model=excluded.model,plan_type=excluded.plan_type,cuota_1_value=excluded.cuota_1_value,
            total_collected=excluded.total_collected,factory_account=excluded.factory_account,
            used_car_flag=excluded.used_car_flag,used_car_details=excluded.used_car_details,lead_source=excluded.lead_source,
            source_sync_run_id=p_run,source_updated_at=now()
          where exists(select 1 from public.source_sync_runs r where r.id=existing.source_sync_run_id and r.source_key=origin)
            and existing.operation_date=excluded.operation_date and existing.seller_id=seller
            and existing.client_name=excluded.client_name and existing.brand=excluded.brand
            and (sx is null or existing.subscription_number is null or lower(btrim(existing.subscription_number))=lower(sx))
          returning id into operation;
          if not found then issue := 'conflicting_identity';
          else
            insert into public.app_control_sale_receipts values(p_run,identity_key,operation);
          end if;
        exception when unique_violation then issue := 'subscription_collision';
          when no_data_found or too_many_rows then issue := 'unresolved_roster_reference';
          when data_exception or integrity_constraint_violation then issue := 'invalid_sale';
        end;
      end if;
      if issue is not null then
        if issue not in ('subscription_collision','unresolved_roster_reference','invalid_sale','conflicting_identity',
          'historical_missing_id','invalid_external_id','ambiguous_id','ambiguous_subscription','invalid_operation_date',
          'missing_required_sale_data','missing_roster_reference','missing_external_sale_id') then raise exception 'invalid_issue'; end if;
        insert into public.source_sync_errors(run_id,source_key,error_code,error_message,source_sheet_row)
          values(p_run,identity_key,issue,'Fila no importada.',(entry->>'sheetRow')::integer);
        failures := failures+1;
      end if;
    end loop;
  end if;
  update public.source_sync_runs set completed_at=now(),row_count=jsonb_array_length(p_rows),error_count=failures,
    run_status=case when p_failure is not null then 'failed' when failures>0 then 'completed_with_errors' else 'completed' end
    where id=p_run;
  return failures;
end $$;
revoke all on function public.finish_app_control_sales(uuid,jsonb,text) from public, anon, authenticated;
grant execute on function public.finish_app_control_sales(uuid,jsonb,text) to service_role;


-- Only trusted server-side staging can provide a batch. Administration General
-- sees a summary and confirms an immutable snapshot with its own app session.
create table public.seller_source_review_batches (
  id uuid primary key,
  label text not null check (char_length(btrim(label)) between 1 and 120),
  decisions jsonb not null check (
    case when jsonb_typeof(decisions) = 'array' then jsonb_array_length(decisions) between 1 and 200 else false end
  ),
  staged_at timestamptz not null default now(),
  confirmed_at timestamptz,
  confirmed_by uuid references auth.users(id),
  check ((confirmed_at is null) = (confirmed_by is null))
);

alter table public.seller_source_review_batches enable row level security;
revoke all on public.seller_source_review_batches from public, anon, authenticated, service_role;
grant select, insert (id, label, decisions) on public.seller_source_review_batches to service_role;
revoke execute on function public.confirm_seller_source_reviews(jsonb) from authenticated;

create function public.list_seller_source_review_batches()
returns table (id uuid, label text, plan_count integer, conventional_count integer, confirmed_at timestamptz)
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or public.current_app_role()::text is distinct from 'admin' then
    raise exception 'source_review_forbidden' using errcode = '42501';
  end if;
  return query
  select b.id, b.label,
    jsonb_array_length(jsonb_path_query_array(b.decisions, '$[*] ? (@.classification == "plan")')),
    jsonb_array_length(jsonb_path_query_array(b.decisions, '$[*] ? (@.classification == "convencional")')),
    b.confirmed_at
  from public.seller_source_review_batches b
  order by b.staged_at desc, b.id;
end;
$$;

create function public.confirm_seller_source_review_batch(p_batch_id uuid)
returns timestamptz
language plpgsql security definer
set search_path = ''
as $$
declare
  batch public.seller_source_review_batches%rowtype;
  confirmed timestamptz;
begin
  if auth.uid() is null or public.current_app_role()::text is distinct from 'admin' then
    raise exception 'source_review_forbidden' using errcode = '42501';
  end if;
  select * into batch from public.seller_source_review_batches where id = p_batch_id for update;
  if not found then raise exception 'source_review_batch_missing' using errcode = 'P0002'; end if;
  if batch.confirmed_at is not null then return batch.confirmed_at; end if;
  perform public.confirm_seller_source_reviews(batch.decisions);
  update public.seller_source_review_batches set confirmed_by = auth.uid(), confirmed_at = now()
    where id = p_batch_id returning confirmed_at into confirmed;
  return confirmed;
end;
$$;

revoke all on function public.list_seller_source_review_batches() from public, anon, authenticated, service_role;
grant execute on function public.list_seller_source_review_batches() to authenticated;
revoke all on function public.confirm_seller_source_review_batch(uuid) from public, anon, authenticated, service_role;
grant execute on function public.confirm_seller_source_review_batch(uuid) to authenticated;
