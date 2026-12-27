create table public.presentation_draft_documents (
  operation_id uuid not null references public.presentation_drafts(operation_id) on delete cascade,
  kind text not null check (kind in (
    'dni_front', 'dni_back', 'debit_authorization', 'secured_delivery', 'payment_card',
    'email_confirmation', 'payment_receipt'
  )),
  storage_path text not null unique,
  primary key (operation_id, kind)
);

alter table public.presentation_draft_documents enable row level security;
revoke all on public.presentation_draft_documents from public, anon, authenticated, service_role;
grant select on public.presentation_draft_documents to service_role;

create table public.presentation_confirmations (
  operation_id uuid primary key references public.presentation_drafts(operation_id) on delete restrict,
  confirmed_by uuid not null,
  confirmed_at timestamptz not null default now(),
  draft_revision integer not null check (draft_revision >= 0)
);

alter table public.presentation_confirmations enable row level security;
revoke all on public.presentation_confirmations from public, anon, authenticated, service_role;
grant select, insert on public.presentation_confirmations to service_role;
