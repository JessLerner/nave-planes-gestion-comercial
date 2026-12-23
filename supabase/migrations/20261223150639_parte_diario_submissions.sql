create table public.parte_diario_submissions (
  sale_id uuid primary key,
  actor_id uuid not null,
  seller_id uuid not null,
  seller_staff_id uuid not null,
  team_id uuid not null,
  supervisor_staff_id uuid not null,
  branch text,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  operation_id uuid unique references public.sales_operations(id),
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  check ((operation_id is null) = (confirmed_at is null))
);
alter table public.parte_diario_submissions enable row level security;
revoke all on public.parte_diario_submissions from public, anon, authenticated, service_role;
