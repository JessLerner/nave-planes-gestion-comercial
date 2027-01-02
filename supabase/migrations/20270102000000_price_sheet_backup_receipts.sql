alter table public.price_sheet_jobs
  add column requires_backup boolean not null default false, add column prepared_batch jsonb,
  add column backup_receipts jsonb, add column backup_attempts integer not null default 0, add column backup_retry_after timestamptz;

-- Called only by the server after the signed writer has confirmed a re-read.
create or replace function public.confirm_price_sheet_batch(
  p_job_id uuid, p_payload_hash text, p_receipts jsonb
) returns void
language plpgsql
set search_path = ''
as $$
declare
  job public.price_sheet_jobs%rowtype;
  draft public.price_list_versions%rowtype;
  change jsonb;
  receipt jsonb;
  prior uuid;
  version_id uuid;
  base_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('monthly-price-sheet'));
  select * into strict job from public.price_sheet_jobs where id = p_job_id for update;
  if (job.state <> 'running' and not (job.state = 'success' and job.backup_receipts is not null)) or not job.requires_backup or job.payload_hash is distinct from p_payload_hash
      or p_payload_hash is null or p_payload_hash !~ '^[a-f0-9]{64}$'
      or jsonb_typeof(job.prepared_batch) is distinct from 'array'
      or jsonb_typeof(p_receipts) is distinct from 'array' then
    raise exception 'El pedido preparado cambió o no está disponible.';
  end if;
  if jsonb_array_length(job.prepared_batch) = 0
      or jsonb_array_length(job.prepared_batch) <> jsonb_array_length(p_receipts)
      or (select count(distinct entry->>'brand') from jsonb_array_elements(job.prepared_batch) entry)
        <> jsonb_array_length(job.prepared_batch)
      or (select count(distinct entry->>'versionId') from jsonb_array_elements(p_receipts) entry)
        <> jsonb_array_length(p_receipts) then
    raise exception 'El lote de respaldo está incompleto.';
  end if;
  if job.backup_receipts is not null then
    if job.backup_receipts = p_receipts then return; end if;
    raise exception 'El pedido ya tiene recibos distintos.';
  end if;

  -- Writers of structure adjustments need not take the monthly advisory lock.
  -- Prevent concurrent inserts as well as edits while checking preservation.
  lock table public.price_list_item_surcharges, public.price_list_item_subscriptions in share mode;

  for change in select value from jsonb_array_elements(job.prepared_batch) order by value->>'brand' loop
    version_id := (change->>'versionId')::uuid;
    base_id := (change->>'baseId')::uuid;
    select value into receipt from jsonb_array_elements(p_receipts)
      where value->>'versionId' = version_id::text;
    select * into strict draft from public.price_list_versions where id = version_id for update;
    if draft.status <> 'draft' or draft.brand is distinct from change->>'brand'
        or draft.based_on_version_id is distinct from base_id
        or draft.sheet_snapshot_hash is null
        or draft.sheet_snapshot_hash is distinct from change->>'snapshotHash'
        or receipt->>'snapshotHash' is distinct from draft.sheet_snapshot_hash
        or coalesce(receipt->>'digest','') !~ '^[a-f0-9]{64}$'
        or receipt->>'digest' is distinct from coalesce(change->>'workbookDigest',change->>'digest')
        or receipt->>'key' is distinct from
          (to_char(draft.effective_date,'YYYY/MM') || '/' || draft.id::text || case when change ? 'workbookDigest' then '.xlsx' else '.json' end) then
      raise exception 'El recibo no corresponde al borrador.';
    end if;
    select id into prior from public.price_list_versions
      where brand = draft.brand and status = 'published_to_managers'
      order by effective_date desc, version_number desc, id limit 1 for update;
    if prior is distinct from base_id then
      raise exception 'La versión vigente cambió.';
    end if;
    perform 1 from public.price_list_items where price_list_version_id = prior for update;
    if exists (
      select 1 from public.price_list_items i where i.price_list_version_id = prior and (
        i.base_surcharge <> 0
        or exists (select 1 from public.price_list_item_surcharges s where s.price_list_item_id = i.id)
        or exists (select 1 from public.price_list_item_subscriptions s where s.price_list_item_id = i.id
          and (s.normal_1,s.normal_3,s.ultra) is distinct from
              (i.subscription_normal_1,i.subscription_normal_3,i.subscription_ultra))
      )
    ) then
      raise exception 'Los ajustes de la vigente requieren conciliación.';
    end if;
    update public.price_list_versions set status = 'archived', archived_at = now() where id = prior;
    update public.price_list_versions set status = 'published_to_managers', published_for_managers_at = now()
      where id = version_id;
    insert into public.price_list_import_audit
      (actor_id,source_id,source_tab,brand,effective_date,previous_version_id,new_version_id,new_snapshot_hash,outcome,changed_summary)
      values (job.requested_by,draft.sheet_source_id,draft.sheet_source_tab,draft.brand,draft.effective_date,
        prior,version_id,draft.sheet_snapshot_hash,'published','{}'::jsonb);
  end loop;
  update public.price_sheet_jobs set state = 'success', backup_receipts = p_receipts,
    prepared_batch = (select jsonb_agg(value - 'contentBase64' order by ordinal)
      from jsonb_array_elements(job.prepared_batch) with ordinality as b(value,ordinal)),
    finished_at = clock_timestamp(),
    results = (select jsonb_agg(jsonb_build_object('brand',result->>'brand','status',
      case when result->>'status' = 'pending_review' then 'published' else result->>'status' end)
      order by ordinal)
      from jsonb_array_elements(job.results) with ordinality as r(result,ordinal))
    where id = p_job_id;
end;
$$;

revoke all on function public.confirm_price_sheet_batch(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.confirm_price_sheet_batch(uuid,text,jsonb) to service_role;
