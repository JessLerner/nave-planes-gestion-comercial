begin;

alter table public.presentation_draft_documents
  drop constraint presentation_draft_documents_kind_check,
  add constraint presentation_draft_documents_kind_check check (kind in (
    'dni_front', 'dni_back', 'debit_authorization', 'secured_delivery', 'payment_card',
    'email_confirmation', 'payment_receipt', 'debit_holder_front', 'debit_holder_back',
    'debit_payment_proof', 'used_car_registration', 'cash_holder_front', 'cash_holder_back'
  ));

create schema presentation_private;
revoke all on schema presentation_private from public, anon, authenticated, service_role;
grant usage on schema presentation_private to service_role;

create table presentation_private.templates (
  version text not null check (version = 'rev17/v1'),
  object_name text not null check (object_name in ('administrative.json', 'sales-minute.pdf', 'cash.json', 'cash-sheet.pdf')),
  content bytea not null check (octet_length(content) between 1 and 8388608),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$' and sha256 = encode(pg_catalog.sha256(content), 'hex')),
  primary key (version, object_name)
);

create table presentation_private.issued_dossiers (
  operation_id uuid not null references public.presentation_confirmations(operation_id),
  kind text not null check (kind in ('administrative', 'cash')),
  template_version text not null check (template_version = 'rev17/v1'),
  issued_by uuid not null,
  issued_at timestamptz not null default now(),
  content bytea not null check (octet_length(content) between 5 and 67108864),
  sha256 text generated always as (encode(pg_catalog.sha256(content), 'hex')) stored,
  primary key (operation_id, kind)
);

revoke all on all tables in schema presentation_private from public, anon, authenticated, service_role;
grant select on presentation_private.templates to service_role;
grant select, insert (operation_id, kind, template_version, issued_by, content)
  on presentation_private.issued_dossiers to service_role;

commit;
