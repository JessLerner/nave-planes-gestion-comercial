create table public.fox_connector_batches (
  device_id text not null,
  attempt_id uuid not null,
  batch_number integer not null check (batch_number between 0 and 199),
  row_count integer not null check (row_count between 1 and 100),
  leads jsonb not null check (jsonb_typeof(leads) = 'array' and jsonb_array_length(leads) = row_count),
  created_at timestamptz not null default now(),
  primary key (device_id, attempt_id, batch_number)
);
create index fox_connector_batches_created_at_idx on public.fox_connector_batches(created_at);
alter table public.fox_connector_batches enable row level security;
revoke all on public.fox_connector_batches from public, anon, authenticated;
