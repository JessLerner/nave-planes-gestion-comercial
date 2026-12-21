-- Other permissive policies in this shared bucket may match the same UUID.
create policy incorporation_storage_scope_guard on storage.objects as restrictive
for select to authenticated using (
  bucket_id <> 'rrhh-legajos'
  or coalesce((storage.foldername(name))[1], '') <> 'incorporations'
  or exists (
    select 1 from public.incorporation_requests r
    where r.id::text = (storage.foldername(name))[2]
      and public.can_access_incorporation(r.supervisor_staff_id, r.requested_by, r.status)
  )
);
