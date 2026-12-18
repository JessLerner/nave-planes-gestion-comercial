-- An existing case/space collision must be reconciled before applying this index.
create unique index sales_operations_subscription_normalized_uidx
on public.sales_operations (lower(btrim(subscription_number)))
where nullif(btrim(subscription_number),'') is not null;

alter table public.source_sync_errors add column source_sheet_row integer check (source_sheet_row >= 2);
create table public.app_control_sale_receipts (
  run_id uuid not null references public.source_sync_runs(id),
  external_id text not null,
  operation_id uuid not null references public.sales_operations(id),
  primary key (run_id, external_id)
);
alter table public.app_control_sale_receipts enable row level security;
revoke all on public.app_control_sale_receipts from public, anon, authenticated;
grant insert, select on public.app_control_sale_receipts to service_role;

create function public.finish_app_control_sales(p_run uuid, p_rows jsonb, p_failure text default null)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  entry jsonb; sale jsonb; identity_key text; sx text; issue text;
  seller uuid; team uuid; operation uuid; failures integer := 0;
  origin constant text := 'app_control_operaciones:id_ventas';
begin
  perform 1 from public.source_sync_runs where id=p_run and source_key=origin and run_status='running' for update;
  if not found then raise exception 'invalid_run'; end if;
  if p_failure is not null then
    if p_failure not in ('producer_auth','producer_error','producer_http','invalid_contract','source_unavailable','invalid_redirect','invalid_endpoint','persistence_failed') then raise exception 'invalid_failure'; end if;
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
          select s.id,t.id into strict seller,team from public.sellers s
          join public.teams t on t.id=s.team_id
          where s.active and t.active and t.is_sales_team
            and lower(btrim(t.name))=lower(btrim(sale->>'teamName'))
            and lower(btrim(s.full_name))=lower(btrim(sale->>'sellerName'))
          for share of s,t;
          insert into public.sales_operations as existing
            (external_id,operation_date,client_name,brand,model,plan_type,cuota_1_value,total_collected,
             factory_account,used_car_flag,used_car_details,subscription_number,seller_id,team_id,lead_source,source_updated_at,source_sync_run_id)
          values(identity_key,(sale->>'operationDate')::date,sale->>'clientName',sale->>'brand',sale->>'model',sale->>'planType',
            (sale->>'cuota1Value')::numeric,(sale->>'totalCollected')::numeric,sale->>'factoryAccount',(sale->>'usedCarFlag')::boolean,
            nullif(sale->'usedCarDetails','null'::jsonb),sx,seller,team,sale->>'leadSource',now(),p_run)
          on conflict(external_id) do update set
            subscription_number=coalesce(existing.subscription_number,excluded.subscription_number),
            model=excluded.model,plan_type=excluded.plan_type,cuota_1_value=excluded.cuota_1_value,
            total_collected=excluded.total_collected,factory_account=excluded.factory_account,
            used_car_flag=excluded.used_car_flag,used_car_details=excluded.used_car_details,lead_source=excluded.lead_source,
            source_sync_run_id=p_run,source_updated_at=now()
          where exists(select 1 from public.source_sync_runs r where r.id=existing.source_sync_run_id and r.source_key=origin)
            and existing.operation_date=excluded.operation_date and existing.team_id=team and existing.seller_id=seller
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
