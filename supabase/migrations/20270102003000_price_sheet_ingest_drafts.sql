-- The direct role predates draft-only imports. Promotion stays server-side.
do $$
begin
  if not exists (select 1 from pg_roles where rolname='listas_ingest') then
    return;
  end if;

  alter policy listas_ingest_versions_insert on public.price_list_versions
    with check (
      brand in ('Renault','Jeep/RAM','Peugeot','Citroën','Fiat','Leapmotor')
      and sheet_snapshot_hash is not null
      and status='draft'::public.price_list_status
    );

  alter policy listas_ingest_items_insert on public.price_list_items
    with check (
      exists (
        select 1 from public.price_list_versions v
        where v.id=price_list_items.price_list_version_id
          and v.sheet_snapshot_hash is not null
          and v.status='draft'::public.price_list_status
      )
    );
end;
$$;
