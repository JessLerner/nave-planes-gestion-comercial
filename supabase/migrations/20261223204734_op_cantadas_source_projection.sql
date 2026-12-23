-- Source projection for OP Cantadas. Keep the existing operation UUID, receipts and importer.
alter table public.sales_operations
  add column cantada_source jsonb check (cantada_source is null or jsonb_typeof(cantada_source) = 'object'),
  add column cantada_deleted_at timestamptz,
  add constraint sales_operations_cantada_baja_status check (cantada_deleted_at is null or status='caido');
alter table public.source_sync_runs add column cantadas_full_snapshot boolean not null default false;

create table public.cantada_changes (
  id uuid primary key,
  operation_id uuid not null references public.sales_operations(id),
  actor_id uuid not null,
  action text not null check (action in ('edit', 'delete')),
  before_value jsonb not null,
  requested jsonb,
  after_value jsonb,
  created_at timestamptz not null default now(),
  applied_at timestamptz
);
alter table public.cantada_changes enable row level security;
revoke all on public.cantada_changes from public, anon, authenticated, service_role;
create unique index cantada_changes_one_pending_edit on public.cantada_changes (operation_id)
  where action='edit' and applied_at is null;

create index sales_operations_cantadas_scope on public.sales_operations (operation_date desc, id desc)
  where cantada_deleted_at is null and starts_with(external_id,'app_control_operaciones:id_ventas:');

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
          -- A tombstone is keyed by the existing operation identity and survives every import.
          if exists (select 1 from public.sales_operations o where o.external_id=identity_key and o.cantada_deleted_at is not null) then continue; end if;
          operation_date := (sale->>'operationDate')::date;
          select o.seller_id, o.team_id into seller,team
          from public.sales_operations o
          left join public.parte_diario_submissions native on native.operation_id=o.id
          where o.external_id=identity_key and sale ? 'cantada'
            and ((
              o.cantada_source is null and native.sale_id is not null
              and native.payload->>'vendedor' is not distinct from sale->>'sellerName'
              and native.payload->>'equipoVenta' is not distinct from sale->>'teamName'
            ) or (
              o.cantada_source->'fields'->>'seller' is not distinct from sale->'cantada'->'fields'->>'seller'
              and o.cantada_source->'fields'->>'team' is not distinct from sale->'cantada'->'fields'->>'team'
            ));
          if not found then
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
          if sale ? 'cantada' then
            -- Never infer a historical team from the seller's current team.
            select distinct d.historical_team_id into strict team
            from public.seller_source_review_decisions d
            join public.sellers staff on staff.staff_member_id=d.staff_member_id
            where d.source_key=origin and d.classification='plan'
              and d.historical_team_id is not null and staff.id=seller
              and lower(btrim(d.source_name))=lower(btrim(sale->>'sellerName'))
              and operation_date between d.valid_from and d.valid_until;
          end if;
          end if;
          insert into public.sales_operations as existing
            (external_id,operation_date,client_name,brand,model,plan_type,cuota_1_value,total_collected,
             factory_account,used_car_flag,used_car_details,subscription_number,seller_id,team_id,lead_source,source_updated_at,source_sync_run_id,source_team_name,cantada_source)
          values(identity_key,(sale->>'operationDate')::date,sale->>'clientName',sale->>'brand',sale->>'model',sale->>'planType',
            (sale->>'cuota1Value')::numeric,(sale->>'totalCollected')::numeric,sale->>'factoryAccount',(sale->>'usedCarFlag')::boolean,
            nullif(sale->'usedCarDetails','null'::jsonb),sx,seller,team,sale->>'leadSource',now(),p_run,sale->>'teamName',sale->'cantada')
          on conflict(external_id) do update set
            subscription_number=case when excluded.cantada_source is not null then excluded.subscription_number
                                     else coalesce(existing.subscription_number,excluded.subscription_number) end,
            client_name=case when excluded.cantada_source is not null then excluded.client_name else existing.client_name end,
            brand=case when excluded.cantada_source is not null then excluded.brand else existing.brand end,
            cantada_source=coalesce(excluded.cantada_source,existing.cantada_source),
            model=excluded.model,plan_type=excluded.plan_type,cuota_1_value=excluded.cuota_1_value,
            total_collected=excluded.total_collected,factory_account=excluded.factory_account,
            used_car_flag=excluded.used_car_flag,used_car_details=excluded.used_car_details,lead_source=excluded.lead_source,
            source_sync_run_id=p_run,source_updated_at=now()
          where exists(select 1 from public.source_sync_runs r where r.id=existing.source_sync_run_id and r.source_key=origin)
            and existing.operation_date=excluded.operation_date and existing.seller_id=seller
            and existing.cantada_deleted_at is null
            and (excluded.cantada_source is null or existing.team_id is not distinct from team)
            and (excluded.cantada_source is not null or (
              existing.client_name=excluded.client_name and existing.brand=excluded.brand
              and (sx is null or existing.subscription_number is null or lower(btrim(existing.subscription_number))=lower(sx))
            ))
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
