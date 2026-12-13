-- Parte Diario: a subscription can be shared by distinct clients.
-- Keep the UUID constraint (external_id) and all receipts unchanged. Create
-- the replacement before removing either legacy single-column guard.
do $migration$
begin
  create unique index sales_operations_subscription_client_uidx
    on public.sales_operations (
      lower(btrim(subscription_number)),
      -- Match Apps Script and the Edge: NFC, lowercase, trim and collapse
      -- ECMAScript whitespace, including non-breaking spaces pasted from Sheets.
      btrim(regexp_replace(lower(normalize(client_name, NFC)),
        U&'[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+', ' ', 'g'))
    )
    where nullif(btrim(subscription_number), '') is not null;

  alter table public.sales_operations drop constraint sales_operations_subscription_number_key;
  drop index public.sales_operations_subscription_normalized_uidx;
end;
$migration$;
