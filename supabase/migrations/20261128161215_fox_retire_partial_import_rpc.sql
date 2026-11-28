-- The former browser RPC commits each batch independently. Retire direct
-- execution after the atomic API is deployed; historical data is unchanged.
revoke execute on function public.import_fox_leads(date,date,date,text,text,jsonb)
  from public, anon, authenticated;
