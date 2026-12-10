-- The enum label is compared as text below so it is not used as a new enum
-- value inside the same migration transaction.
alter type public.staff_departure_notice_status add value if not exists 'BORRADOR';

-- Drafts and their documents are visible exclusively to their author. Existing
-- access for submitted notices remains unchanged.
drop policy if exists departure_notices_scoped_read on public.staff_departure_notices;
create policy departure_notices_scoped_read on public.staff_departure_notices
  for select to authenticated using (
    reported_by = (select auth.uid()) or
    (status::text <> 'BORRADOR' and public.can_access_departure_notice(supervisor_staff_id, reported_by))
  );

drop policy if exists departure_documents_scoped_read on public.staff_departure_notice_documents;
create policy departure_documents_scoped_read on public.staff_departure_notice_documents
  for select to authenticated using (
    exists (select 1 from public.staff_departure_notices n where n.id = notice_id
      and (n.reported_by = (select auth.uid()) or
        (n.status::text <> 'BORRADOR' and public.can_access_departure_notice(n.supervisor_staff_id,n.reported_by))))
  );

drop policy if exists departure_decisions_scoped_read on public.staff_departure_notice_decisions;
create policy departure_decisions_scoped_read on public.staff_departure_notice_decisions
  for select to authenticated using (
    exists (select 1 from public.staff_departure_notices n where n.id = notice_id
      and (n.reported_by = (select auth.uid()) or
        (n.status::text <> 'BORRADOR' and public.can_access_departure_notice(n.supervisor_staff_id,n.reported_by))))
  );

drop policy if exists departure_storage_upload on storage.objects;
create policy departure_storage_upload on storage.objects for insert to authenticated
  with check (bucket_id='rrhh-legajos' and (storage.foldername(name))[1]='departures'
    and exists (select 1 from public.staff_departure_notices n
      where n.id::text=(storage.foldername(name))[2] and n.reported_by=(select auth.uid())
        and n.status::text in ('BORRADOR','PENDIENTE_REVISION','OBSERVADO')));

drop policy if exists departure_storage_scoped_read on storage.objects;
create policy departure_storage_scoped_read on storage.objects for select to authenticated
  using (bucket_id='rrhh-legajos' and (storage.foldername(name))[1]='departures'
    and exists (select 1 from public.staff_departure_notices n
      where n.id::text=(storage.foldername(name))[2]
        and (n.reported_by=(select auth.uid()) or
          (n.status::text <> 'BORRADOR' and public.can_access_departure_notice(n.supervisor_staff_id,n.reported_by)))));

-- Other permissive policies on this bucket must not grant access to a draft
-- through an unrelated object prefix or a coincident identifier.
drop policy if exists departure_draft_storage_privacy on storage.objects;
create policy departure_draft_storage_privacy on storage.objects as restrictive
  for select to authenticated using (
    bucket_id <> 'rrhh-legajos' or coalesce((storage.foldername(name))[1], '') <> 'departures'
    or exists (select 1 from public.staff_departure_notices n
      where n.id::text=(storage.foldername(name))[2]
        and (n.reported_by=(select auth.uid()) or
          (n.status::text <> 'BORRADOR' and public.can_access_departure_notice(n.supervisor_staff_id,n.reported_by))))
  );
