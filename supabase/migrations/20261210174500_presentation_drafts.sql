create table public.presentation_drafts (
  operation_id uuid primary key references public.sales_operations(id) on delete restrict,
  seller_staff_member_id uuid not null references public.staff_members(id) on delete restrict,
  created_by uuid not null,
  created_at timestamptz not null default now()
);

alter table public.presentation_drafts enable row level security;
revoke all on public.presentation_drafts from public, anon, authenticated, service_role;
grant select, insert, update (operation_id) on public.presentation_drafts to service_role;
