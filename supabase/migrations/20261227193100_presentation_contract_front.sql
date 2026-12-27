alter table public.presentation_drafts
  add column contract_front_pdf bytea
    check (octet_length(contract_front_pdf) <= 4194304);

grant update (contract_front_pdf) on public.presentation_drafts to service_role;
