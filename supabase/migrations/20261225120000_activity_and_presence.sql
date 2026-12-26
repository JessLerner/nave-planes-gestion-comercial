create schema if not exists naveplan_private;

create table naveplan_private.activity_events (
  event_id uuid primary key,
  occurred_at timestamptz not null,
  actor_id uuid,
  actor_role text,
  module text not null check (module in (
    'legajos','incorporaciones','ventas','cantadas','presentadas','parte_diario','listas','permisos',
    'cuentas','sesion','fox','scoring','avisos','anticipos','recursos'
  )),
  action text not null check (action in (
    'create','update','deactivate','team_change','supervisor_change','delete','void',
    'deposit_cancel','present','status_change','permission_change','login','logout','sync'
  )),
  result text,
  manager_staff_id uuid,
  team_id uuid,
  changes jsonb,
  constraint activity_event_minimal check (
    (action='delete' and actor_id is not null and actor_role is null and result is null
      and manager_staff_id is null and team_id is null and changes is null)
    or (action<>'delete' and actor_role is not null and result in ('success','failure')
      and (actor_id is null)=(actor_role='system'))
  ),
  constraint activity_event_changes check (changes is null or
    (module in ('legajos','cuentas','permisos','listas') and result='success'
      and jsonb_typeof(changes)='array' and jsonb_array_length(changes)<=6))
);
create index activity_events_recent on naveplan_private.activity_events (occurred_at desc,event_id desc);
create index activity_events_manager on naveplan_private.activity_events (manager_staff_id,occurred_at desc,event_id desc);
create index activity_events_actor on naveplan_private.activity_events (actor_id,occurred_at desc);
alter table naveplan_private.activity_events enable row level security;
revoke all on naveplan_private.activity_events from public, anon, authenticated;
grant usage on schema naveplan_private to service_role;
grant select,insert on naveplan_private.activity_events to service_role;

create table naveplan_private.activity_presence_sessions (
  session_id uuid primary key,
  user_id uuid not null,
  started_at timestamptz not null,
  expires_at timestamptz,
  last_seen_at timestamptz not null,
  last_activity_at timestamptz,
  revoked_at timestamptz,
  constraint activity_presence_times check (
    started_at <= last_seen_at and
    (last_activity_at is null or (started_at <= last_activity_at and last_activity_at <= last_seen_at)) and
    (revoked_at is null or revoked_at >= started_at) and
    (expires_at is null or expires_at > started_at)
  )
);
create index activity_presence_user_seen on naveplan_private.activity_presence_sessions (user_id,last_seen_at desc);
create index activity_presence_seen on naveplan_private.activity_presence_sessions (last_seen_at desc);
alter table naveplan_private.activity_presence_sessions enable row level security;
revoke all on naveplan_private.activity_presence_sessions from public, anon, authenticated;
grant select,insert,update on naveplan_private.activity_presence_sessions to service_role;
