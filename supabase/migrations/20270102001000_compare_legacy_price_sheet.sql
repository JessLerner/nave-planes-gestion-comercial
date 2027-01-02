-- Give the existing ingest role a verdict, not SELECT on private price tables.
create or replace function public.compare_legacy_price_sheet(
  p_version uuid, p_source text, p_tab text, p_period date, p_items jsonb
) returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  stored jsonb;
  complete boolean;
begin
  if not exists (
    select 1 from public.price_list_versions v
    where v.id=p_version and v.status='published_to_managers'
      and v.effective_date=p_period and v.sheet_source_id=p_source and v.sheet_source_tab=p_tab
  ) or jsonb_typeof(p_items) is distinct from 'object' or p_items='{}'::jsonb then
    return 'identity';
  end if;

  select jsonb_object_agg(i.source_key,jsonb_build_object(
    'model',btrim(i.model),'planType',btrim(i.plan_type),'totalInstallments',i.total_installments,
    'basicValue',i.basic_value,'pureInstallment',i.pure_installment,'cuota1Value',f.cuota_1_value,
    'normal1',i.subscription_normal_1,'normal3',i.subscription_normal_3,'ultra',i.subscription_ultra,
    'deliveryTerms',nullif(btrim(i.delivery_terms),''),
    'segments',s.values
  )), bool_and(coalesce(
    nullif(btrim(i.source_key),'') is not null and nullif(btrim(i.model),'') is not null
    and nullif(btrim(i.plan_type),'') is not null and i.total_installments >= 2
    and i.basic_value > 0 and i.pure_installment > 0 and f.cuota_1_value > 0
    and i.subscription_normal_1 >= 0 and i.subscription_normal_3 >= 0 and i.subscription_ultra >= 0
    and s.complete and s.last_installment=i.total_installments
  ,false)) and count(*)=count(distinct i.source_key)
  into stored,complete
  from public.price_list_items i
  left join public.price_list_factory_values f on f.price_list_item_id=i.id
  cross join lateral (
    select jsonb_agg(jsonb_build_array(t.installment_from,t.installment_to,t.quota_value) order by t.installment_from) as values,
      coalesce(bool_and(t.installment_from=t.expected_from and t.quota_value>0 and t.stamp_value=0),false) as complete,
      max(t.installment_to) as last_installment
    from (
      select segment.*,lag(segment.installment_to,1,1) over (order by segment.installment_from)+1 as expected_from
      from public.price_list_installment_segments segment where segment.price_list_item_id=i.id
    ) t
  ) s
  where i.price_list_version_id=p_version
    and i.source_key is not null;

  if stored is null or complete is not true or exists (
    select 1 from public.price_list_items where price_list_version_id=p_version and source_key is null
  ) then
    return 'incomplete';
  end if;
  return case when stored=p_items then 'unchanged' else 'changed' end;
end;
$$;

revoke all on function public.compare_legacy_price_sheet(uuid,text,text,date,jsonb)
  from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname='listas_ingest') then
    grant execute on function public.compare_legacy_price_sheet(uuid,text,text,date,jsonb) to listas_ingest;
  end if;
end;
$$;
