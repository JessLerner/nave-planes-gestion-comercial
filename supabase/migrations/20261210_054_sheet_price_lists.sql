alter table public.price_list_versions add column sheet_snapshot_hash text, add column sheet_source_id text, add column sheet_source_tab text;

alter table public.price_list_items drop constraint price_list_items_base_surcharge_check;
alter table public.price_list_items add constraint price_list_items_base_surcharge_check check (base_surcharge >= 0);

revoke execute on function public.publish_price_list_to_managers(uuid) from public, anon, authenticated;
revoke execute on function public.confirm_price_list_for_my_structure(uuid) from public, anon, authenticated;

create or replace function public.can_manage_price_lists() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.profiles p where p.id=auth.uid() and p.role in ('admin','direccion'))
$$;
