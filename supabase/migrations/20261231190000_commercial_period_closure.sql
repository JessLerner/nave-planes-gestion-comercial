alter table public.monthly_config
  add column commercial_closed_at timestamptz,
  add constraint monthly_config_close_date_matches_end
    check (commercial_closed_at is null or
      (commercial_closed_at at time zone 'America/Argentina/Buenos_Aires')::date = end_date),
  add constraint monthly_config_no_overlapping_periods
    exclude using gist (daterange(start_date, end_date, '[]') with &&);

alter table public.parte_diario_submissions
  add column commercial_period_id uuid references public.monthly_config(id);
create index parte_diario_submissions_commercial_period_idx
  on public.parte_diario_submissions(commercial_period_id)
  where commercial_period_id is not null;

-- Goal writers already lock the parent period before inserting a revision.
-- Lock here as well so other callers cannot add a revision during closure.
create function naveplan_private.guard_closed_commercial_goal_write()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  closed_at timestamptz;
begin
  select commercial_closed_at into closed_at
  from public.monthly_config where id = new.period_id for share;
  if closed_at is not null then
    raise exception 'Período no abierto' using errcode = '55000';
  end if;
  return new;
end;
$$;

create trigger guard_closed_commercial_goal_write
before insert on naveplan_private.commercial_goal_revisions
for each row execute function naveplan_private.guard_closed_commercial_goal_write();

create trigger guard_closed_commercial_total_goal_write
before insert on naveplan_private.commercial_total_goal_revisions
for each row execute function naveplan_private.guard_closed_commercial_goal_write();
