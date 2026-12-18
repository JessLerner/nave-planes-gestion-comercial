alter table public.presentation_drafts
  add column sales_method text check (sales_method in ('telefonica', 'presencial', 'hogar')),
  add column sales_minute_revision integer not null default 0 check (sales_minute_revision >= 0);

grant update (sales_method, sales_minute_revision) on public.presentation_drafts to service_role;
