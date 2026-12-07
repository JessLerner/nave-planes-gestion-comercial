create table naveplan_private.commercial_goal_stage_closures (
  goal_revision_id bigint not null references naveplan_private.commercial_goal_revisions(id),
  stage text not null check (stage in ('cantadas','presentadas','scoring_ok')),
  result integer not null check (result >= 0),
  source_cut text not null check (length(btrim(source_cut)) between 1 and 250),
  captured_at timestamptz not null default clock_timestamp(),
  primary key (goal_revision_id, stage)
);

alter table naveplan_private.commercial_goal_stage_closures enable row level security;
revoke all on naveplan_private.commercial_goal_stage_closures from public, anon, authenticated, service_role;
create trigger keep_commercial_goal_stage_closure
before update or delete on naveplan_private.commercial_goal_stage_closures
for each row execute function naveplan_private.keep_commercial_goal_history();

-- Reserved to a trusted backend with a certified source cut. No browser can publish a result.
create function naveplan_private.capture_commercial_goal_stage(
  revision bigint, metric_stage text, verified_result integer, certified_source_cut text
) returns void
language plpgsql
set search_path = pg_catalog, public, naveplan_private
as $$
declare
  goal naveplan_private.commercial_goal_revisions%rowtype;
  cutoff date;
  previous_result integer;
  previous_cut text;
begin
  select * into strict goal from naveplan_private.commercial_goal_revisions where id = revision;
  select end_date into strict cutoff
    from public.monthly_config where id = goal.period_id for update;
  if goal.kind = 'suggested_seller'
    or (clock_timestamp() at time zone 'America/Argentina/Buenos_Aires')::date <= cutoff
    or exists (select 1 from naveplan_private.commercial_goal_revisions newer
      where newer.period_id = goal.period_id and newer.kind = goal.kind and newer.brand = goal.brand
        and newer.recipient_id = goal.recipient_id and newer.id > goal.id)
  then raise exception 'El resultado sólo se congela para la última meta de un período cerrado.' using errcode = '55000'; end if;

  insert into naveplan_private.commercial_goal_stage_closures (goal_revision_id,stage,result,source_cut)
  values (revision,metric_stage,verified_result,certified_source_cut)
  on conflict (goal_revision_id,stage) do nothing;
  select result,source_cut into strict previous_result,previous_cut
    from naveplan_private.commercial_goal_stage_closures where goal_revision_id=revision and stage=metric_stage;
  if previous_result is distinct from verified_result or previous_cut is distinct from certified_source_cut
    then raise exception 'El resultado ya fue congelado con otro corte.' using errcode = '55000'; end if;
end;
$$;

revoke all on function naveplan_private.capture_commercial_goal_stage(bigint,text,integer,text)
  from public, anon, authenticated, service_role;
