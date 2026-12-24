-- DRAFT ONLY. Reconcile ledger, schema ownership and Worker role before migration.
-- UUID is a server mutation receipt independent of the affected entity.
create table naveplan_private.activity_events (
  event_id uuid primary key,
  occurred_at timestamptz not null,
  actor_id uuid,
  actor_role text,
  module text not null,
  action text not null,
  result text,
  manager_staff_id uuid,
  team_id uuid,
  changes jsonb,
  constraint activity_minimal check (
    (action='delete' and actor_id is not null and actor_role is null and result is null
      and manager_staff_id is null and team_id is null and changes is null)
    or (action<>'delete' and actor_role is not null and result is not null
      and result in ('success','failure') and (actor_id is null)=(actor_role='system'))
  ),
  constraint activity_changes check (changes is null or
    (module in ('legajos','cuentas','permisos','listas') and result='success'
      and jsonb_typeof(changes)='array' and jsonb_array_length(changes)<=6))
);
alter table naveplan_private.activity_events enable row level security;
revoke all on naveplan_private.activity_events from public, anon, authenticated;
-- No browser policies. Verify restricted backend SELECT/INSERT access before wiring.
create index activity_recent on naveplan_private.activity_events (occurred_at desc,event_id desc);
create index activity_manager on naveplan_private.activity_events (manager_staff_id,occurred_at desc,event_id desc);
create index activity_actor on naveplan_private.activity_events (actor_id,occurred_at desc);
