-- A saved correction is a new, complete draft. Published versions are immutable.
alter table public.price_list_versions
  add column if not exists based_on_version_id uuid references public.price_list_versions(id) on delete restrict,
  add column if not exists update_mode text check (update_mode in ('partial', 'full'));

create table if not exists public.price_list_item_lineage (
  price_list_item_id uuid primary key references public.price_list_items(id) on delete cascade,
  base_price_list_item_id uuid references public.price_list_items(id) on delete restrict,
  change_kind text not null check (change_kind in ('kept', 'changed', 'added')),
  source_document_id uuid references public.commercial_documents(id) on delete restrict,
  decision jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.price_list_item_confirmation_status (
  confirmation_id uuid not null references public.price_list_structure_confirmations(id) on delete cascade,
  price_list_item_id uuid not null references public.price_list_items(id) on delete cascade,
  status public.price_list_confirmation_status not null default 'pending',
  carried_from_confirmation_id uuid references public.price_list_structure_confirmations(id) on delete set null,
  confirmed_at timestamptz,
  confirmed_by uuid references public.profiles(id) on delete restrict,
  primary key (confirmation_id, price_list_item_id),
  check ((status = 'pending' and confirmed_at is null) or (status in ('confirmed', 'superseded') and confirmed_at is not null))
);

create index if not exists price_list_item_lineage_base_idx on public.price_list_item_lineage(base_price_list_item_id);

alter table public.price_list_item_lineage enable row level security;
alter table public.price_list_item_confirmation_status enable row level security;
revoke all on public.price_list_item_lineage, public.price_list_item_confirmation_status from anon, authenticated;

-- A commercial confirmation is represented per plan. Only an unchanged plan
-- inherits a prior manager's values and approval; changed/additional plans stay pending.
create or replace function public.publish_price_list_to_managers(target_version uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  incomplete_model text;
begin
  if not public.can_manage_price_lists() then raise exception 'No autorizado para publicar listas de precios.'; end if;
  if not exists (select 1 from public.price_list_versions where id=target_version and status='draft') then raise exception 'La lista debe existir y estar en borrador.'; end if;
  if not exists (select 1 from public.price_list_items item where item.price_list_version_id = target_version) then
    raise exception 'La lista no contiene modelos.';
  end if;

  select item.model into incomplete_model
    from public.price_list_items item
   where item.price_list_version_id = target_version
     and item.total_installments > 1
     and exists (
       select 1
         from generate_series(2, item.total_installments) quota_number
        where not exists (
          select 1 from public.price_list_installment_segments segment
           where segment.price_list_item_id = item.id
             and segment.installment_from <= quota_number
             and segment.installment_to >= quota_number
             and segment.total_value > 0
        )
     )
   order by item.sort_order, item.model
   limit 1;

  if incomplete_model is not null then
    raise exception 'No se puede publicar: faltan tramos revisados o importes mayores a cero para %.', incomplete_model;
  end if;

  if exists (select 1 from public.price_list_items i where i.price_list_version_id=target_version and (i.subscription_normal_1 is null or i.subscription_normal_3 is null or i.subscription_ultra is null)) then raise exception 'Completá las tres suscripciones comerciales de cada plan antes de publicar.'; end if;
  update public.price_list_versions set status='published_to_managers', published_for_managers_at=now() where id=target_version;
  insert into public.price_list_structure_confirmations(price_list_version_id,manager_staff_id)
  select target_version,team.manager_staff_id from public.teams team where team.active and team.is_sales_team and team.manager_staff_id is not null group by team.manager_staff_id on conflict do nothing;
  insert into public.price_list_item_subscriptions(confirmation_id,price_list_item_id,normal_1,normal_3,ultra,updated_by)
  select c.id,i.id,i.subscription_normal_1,i.subscription_normal_3,i.subscription_ultra,auth.uid() from public.price_list_structure_confirmations c join public.price_list_items i on i.price_list_version_id=c.price_list_version_id where c.price_list_version_id=target_version on conflict do nothing;
  update public.price_list_item_subscriptions current set normal_1=prior.normal_1,normal_3=prior.normal_3,ultra=prior.ultra,updated_at=now(),updated_by=prior.updated_by
   from public.price_list_structure_confirmations confirmation
   join public.price_list_item_lineage lineage on lineage.change_kind='kept'
   join public.price_list_structure_confirmations prior_confirmation on prior_confirmation.manager_staff_id=confirmation.manager_staff_id and prior_confirmation.status='confirmed'
   join public.price_list_item_subscriptions prior on prior.confirmation_id=prior_confirmation.id and prior.price_list_item_id=lineage.base_price_list_item_id
  where current.confirmation_id=confirmation.id and lineage.price_list_item_id=current.price_list_item_id and confirmation.price_list_version_id=target_version;
  insert into public.price_list_item_confirmation_status(confirmation_id,price_list_item_id,status,carried_from_confirmation_id,confirmed_at,confirmed_by)
  select c.id,i.id,case when lineage.change_kind='kept' and prior_confirmation.id is not null then 'confirmed'::public.price_list_confirmation_status else 'pending'::public.price_list_confirmation_status end,prior_confirmation.id,case when prior_confirmation.id is not null and lineage.change_kind='kept' then prior_confirmation.confirmed_at end,case when prior_confirmation.id is not null and lineage.change_kind='kept' then prior_confirmation.confirmed_by end
    from public.price_list_structure_confirmations c join public.price_list_items i on i.price_list_version_id=c.price_list_version_id
    left join public.price_list_item_lineage lineage on lineage.price_list_item_id=i.id
    left join public.price_list_structure_confirmations prior_confirmation on prior_confirmation.manager_staff_id=c.manager_staff_id and prior_confirmation.status='confirmed' and prior_confirmation.price_list_version_id=(select based_on_version_id from public.price_list_versions where id=target_version)
   where c.price_list_version_id=target_version on conflict do nothing;
end; $$;

create or replace function public.confirm_price_list_for_my_structure(target_version uuid)
returns void language plpgsql security definer set search_path = public as $$
declare target_confirmation uuid;
begin
  select c.id into target_confirmation from public.price_list_structure_confirmations c join public.profiles p on p.id=auth.uid() where c.price_list_version_id=target_version and c.manager_staff_id=p.staff_member_id and p.role='gerente' and c.status='pending';
  if target_confirmation is null then raise exception 'No hay una confirmación pendiente para tu estructura.'; end if;
  if not exists (select 1 from public.price_list_items where price_list_version_id=target_version) or exists (select 1 from public.price_list_items i where i.price_list_version_id=target_version and not exists (select 1 from public.price_list_item_subscriptions s where s.confirmation_id=target_confirmation and s.price_list_item_id=i.id)) then raise exception 'Cada plan debe tener sus tres suscripciones comerciales antes de confirmar.'; end if;
  if exists (select 1 from public.price_list_item_subscriptions where confirmation_id=target_confirmation and (normal_1 is null or normal_3 is null or ultra is null)) then raise exception 'Cada plan debe tener sus tres suscripciones comerciales antes de confirmar.'; end if;
  update public.price_list_item_confirmation_status set status='confirmed',confirmed_at=now(),confirmed_by=auth.uid() where confirmation_id=target_confirmation and status='pending';
  update public.price_list_structure_confirmations set status='confirmed',confirmed_at=now(),confirmed_by=auth.uid() where id=target_confirmation;
end; $$;
