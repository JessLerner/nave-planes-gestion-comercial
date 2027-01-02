create role anon;
create role authenticated;
create role service_role;
create table public.price_list_versions (
 id uuid primary key, brand text, status text, based_on_version_id uuid, sheet_snapshot_hash text,
 effective_date date, version_number int, sheet_source_id text, sheet_source_tab text,
 archived_at timestamptz, published_for_managers_at timestamptz
);
create table public.price_list_items (
 id uuid primary key, price_list_version_id uuid, base_surcharge numeric default 0,
 subscription_normal_1 numeric, subscription_normal_3 numeric, subscription_ultra numeric
);
create table public.price_list_item_surcharges (price_list_item_id uuid);
create table public.price_list_item_subscriptions (price_list_item_id uuid, normal_1 numeric, normal_3 numeric, ultra numeric);
create table public.price_list_import_audit (
 actor_id uuid, source_id text, source_tab text, brand text, effective_date date,
 previous_version_id uuid, new_version_id uuid, new_snapshot_hash text, outcome text, changed_summary jsonb
);
