alter table naveplan_private.commercial_total_goal_revisions
  drop constraint commercial_total_goal_revisions_kind_check,
  add constraint commercial_total_goal_revisions_kind_check
    check (kind in ('proposal','approval','direction','manager'));

create or replace function naveplan_private.write_commercial_total_goal(
  p_actor uuid,p_period uuid,p_team uuid,p_kind text,p_value integer,p_expected bigint,p_proposal bigint
) returns bigint language plpgsql set search_path=pg_catalog,public,naveplan_private
as $$
declare
  actor_role text;
  period public.monthly_config%rowtype;
  previous bigint;
  proposal bigint;
  saved bigint;
begin
  select role::text into actor_role from public.profiles where id=p_actor for share;
  if actor_role is null or not coalesce(
    (p_kind='direction' and actor_role in ('admin','direccion')) or
    (p_kind='proposal' and actor_role='supervisor' and p_team is not null) or
    (p_kind in ('approval','manager') and actor_role='gerente' and p_team is not null),false)
  then raise exception 'Acción fuera de tu alcance' using errcode='42501'; end if;

  select * into period from public.monthly_config where id=p_period for update;
  if not found then raise exception 'Período inexistente' using errcode='P0002'; end if;
  if (clock_timestamp() at time zone 'America/Argentina/Buenos_Aires')::date not between period.start_date and period.end_date
  then raise exception 'Período no abierto' using errcode='55000'; end if;
  if p_team is not null and not exists(
    select 1 from naveplan_private.commercial_goal_scope(p_actor) s where s.kind='ideal_team' and s.recipient_id=p_team)
  then raise exception 'Equipo fuera de tu alcance' using errcode='42501'; end if;

  select r.id into previous from naveplan_private.commercial_total_goal_revisions r
  where r.period_id=p_period and r.team_id is not distinct from p_team and r.kind=p_kind order by r.id desc limit 1;
  if previous is distinct from p_expected then raise exception 'Revisión desactualizada' using errcode='40001'; end if;
  if p_kind='approval' then
    select r.id into proposal from naveplan_private.commercial_total_goal_revisions r
    where r.period_id=p_period and r.team_id=p_team and r.kind='proposal' order by r.id desc limit 1;
    if proposal is null or proposal is distinct from p_proposal
    then raise exception 'Propuesta desactualizada' using errcode='40001'; end if;
  end if;

  insert into naveplan_private.commercial_total_goal_revisions(period_id,team_id,kind,value,proposal_id,actor_id)
  values(p_period,p_team,p_kind,p_value,proposal,p_actor) returning id into saved;
  return saved;
end
$$;
