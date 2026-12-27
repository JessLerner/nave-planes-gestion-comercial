begin;

create table presentation_private.confirmation_transitions (
  operation_id uuid not null references public.presentation_confirmations(operation_id),
  draft_revision integer not null check (draft_revision between 0 and 2147483646),
  state text not null check (state in ('returned', 'confirmed')),
  actor_id uuid not null,
  occurred_at timestamptz not null default now(),
  primary key (operation_id, draft_revision)
);

revoke all on presentation_private.confirmation_transitions from public, anon, authenticated, service_role;
grant select, insert (operation_id, draft_revision, state, actor_id)
  on presentation_private.confirmation_transitions to service_role;

create view presentation_private.effective_confirmations
with (security_invoker = true) as
select original.operation_id,
  coalesce(latest.actor_id, original.confirmed_by) as confirmed_by,
  coalesce(latest.occurred_at, original.confirmed_at) as confirmed_at,
  coalesce(latest.draft_revision, original.draft_revision) as draft_revision
from public.presentation_confirmations original
left join lateral (
  select transition.state, transition.actor_id, transition.occurred_at, transition.draft_revision
  from presentation_private.confirmation_transitions transition
  where transition.operation_id = original.operation_id
  order by transition.draft_revision desc
  limit 1
) latest on true
where latest.state is distinct from 'returned';

revoke all on presentation_private.effective_confirmations from public, anon, authenticated, service_role;
grant select on presentation_private.effective_confirmations to service_role;

commit;
