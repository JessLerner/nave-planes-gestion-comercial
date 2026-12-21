create table public.price_sheet_jobs (
  id uuid primary key default gen_random_uuid(),
  requested_by uuid not null,
  state text not null default 'pending' check (state in ('pending','running','success','error')),
  attempts integer not null default 0,
  created_at timestamptz not null default clock_timestamp(),
  started_at timestamptz,
  lease_until timestamptz,
  lease_id uuid,
  finished_at timestamptz,
  payload_hash text,
  results jsonb,
  message text
);
create unique index price_sheet_one_active on public.price_sheet_jobs ((true))
  where state in ('pending','running');
create index price_sheet_jobs_recent on public.price_sheet_jobs (created_at desc);

create table public.price_sheet_claims (
  id uuid primary key,
  created_at timestamptz not null default clock_timestamp(),
  job_id uuid references public.price_sheet_jobs(id)
);

alter table public.price_sheet_jobs enable row level security;
alter table public.price_sheet_claims enable row level security;
revoke all on public.price_sheet_jobs, public.price_sheet_claims from public, anon, authenticated;
