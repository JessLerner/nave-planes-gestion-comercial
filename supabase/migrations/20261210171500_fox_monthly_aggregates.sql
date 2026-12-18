-- Aggregated official monthly Fox history; existing individual snapshots remain untouched.
create table public.fox_monthly_runs (
  month_start date primary key check (extract(day from month_start) = 1),
  period_start date not null,
  period_end date not null,
  extracted_at timestamptz not null,
  imported_at timestamptz not null,
  import_run_id uuid not null,
  check (period_start = month_start and period_end = (month_start + interval '1 month - 1 day')::date)
);

create table public.fox_monthly_scopes (
  id uuid primary key default gen_random_uuid(),
  month_start date not null references public.fox_monthly_runs(month_start) on delete cascade,
  seller_id uuid,
  team_id uuid,
  supervisor_staff_id uuid,
  manager_staff_id uuid,
  total_leads integer not null check (total_leads >= 0),
  sin_gestion integer not null check (sin_gestion >= 0),
  con_gestion integer not null check (con_gestion >= 0),
  abiertos integer not null check (abiertos >= 0),
  cerrados integer not null check (cerrados >= 0),
  vendidos integer not null check (vendidos >= 0),
  check (sin_gestion + con_gestion = total_leads),
  check (abiertos + cerrados = total_leads),
  check (vendidos <= total_leads),
  unique nulls not distinct (month_start,seller_id,team_id,supervisor_staff_id,manager_staff_id)
);

-- Access is exclusively through the authorized server handler, not the Data API.
alter table public.fox_monthly_runs enable row level security;
alter table public.fox_monthly_scopes enable row level security;
revoke all on public.fox_monthly_runs, public.fox_monthly_scopes from public, anon, authenticated;
grant select, insert, update, delete on public.fox_monthly_runs, public.fox_monthly_scopes to service_role;
