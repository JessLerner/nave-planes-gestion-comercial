begin;
alter table public.presentation_drafts
  add column document_version integer not null default 0 check (document_version >= 0),
  add column prior_subscription text;
alter table presentation_private.issued_dossiers
  add column document_version integer not null default 0 check (document_version >= 0),
  drop constraint issued_dossiers_pkey,
  add primary key (operation_id, document_version, kind);
grant insert (document_version) on presentation_private.issued_dossiers to service_role;
create table presentation_private.dossier_versions (
  operation_id uuid not null references public.presentation_confirmations(operation_id),
  document_version integer not null,
  subscription text not null,
  confirmed_by uuid not null,
  confirmed_at timestamptz not null,
  archived_by uuid not null,
  archived_at timestamptz not null default now(),
  draft jsonb not null,
  contract_front_pdf bytea,
  primary key (operation_id, document_version)
);
create table presentation_private.dossier_version_documents (
  operation_id uuid not null,
  document_version integer not null,
  kind text not null,
  content_type text not null,
  content bytea not null,
  primary key (operation_id, document_version, kind),
  foreign key (operation_id, document_version) references presentation_private.dossier_versions(operation_id, document_version)
);
revoke all on presentation_private.dossier_versions, presentation_private.dossier_version_documents from public, anon, authenticated, service_role;
commit;
