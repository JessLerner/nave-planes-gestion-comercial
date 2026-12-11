alter table public.presentation_drafts
  add column tender_contact_method text check (tender_contact_method in ('whatsapp', 'llamada', 'otros')),
  add column tender_minute_revision integer not null default 0 check (tender_minute_revision >= 0);

grant update (tender_contact_method, tender_minute_revision) on public.presentation_drafts to service_role;
