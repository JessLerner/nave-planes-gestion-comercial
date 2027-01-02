alter table public.price_list_import_audit
  drop constraint price_list_import_audit_outcome_check,
  add constraint price_list_import_audit_outcome_check
    check (outcome in ('published','drafted','unchanged','error'));
