alter table public.presentation_drafts
  add column sales_details jsonb not null default '{}'::jsonb
    check (jsonb_typeof(sales_details) = 'object');

grant update (sales_details) on public.presentation_drafts to service_role;
