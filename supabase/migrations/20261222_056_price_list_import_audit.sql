create table public.price_list_import_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null references public.profiles(id),
  source_id text not null,
  source_tab text not null,
  brand text not null,
  effective_date date not null,
  previous_version_id uuid references public.price_list_versions(id),
  new_version_id uuid references public.price_list_versions(id),
  previous_snapshot_hash text,
  new_snapshot_hash text not null,
  outcome text not null check (outcome in ('published','unchanged','error')),
  changed_summary jsonb not null default '{}'::jsonb,
  error_message text,
  occurred_at timestamptz not null default clock_timestamp()
);

create index price_list_import_audit_brand_date_idx
  on public.price_list_import_audit(brand, effective_date desc, occurred_at desc);

alter table public.price_list_import_audit enable row level security;
create policy price_list_import_audit_read on public.price_list_import_audit
  for select to authenticated using (public.can_manage_price_lists());
revoke all on public.price_list_import_audit from public, anon, authenticated;
grant select on public.price_list_import_audit to authenticated;

-- The existing Edge writer has no BYPASSRLS and only appends audit entries.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'listas_ingest') then
    revoke all on public.price_list_import_audit from listas_ingest;
    grant insert on public.price_list_import_audit to listas_ingest;
    create policy price_list_import_audit_ingest on public.price_list_import_audit
      for insert to listas_ingest with check (true);
  end if;
end
$$;
