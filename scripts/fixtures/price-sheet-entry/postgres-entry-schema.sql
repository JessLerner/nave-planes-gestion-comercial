create extension if not exists pgcrypto;
create role listas_ingest;
alter table public.price_list_versions alter column id set default gen_random_uuid();
alter table public.price_list_versions add column name text, add column created_by uuid;
alter table public.price_list_items alter column id set default gen_random_uuid();
alter table public.price_list_items add column source_key text,add column model text,add column plan_type text,
 add column total_installments int,add column basic_value numeric,add column pure_installment numeric,
 add column source_details jsonb,add column delivery_terms text,add column sort_order int;
create table public.price_list_factory_values(price_list_item_id uuid,cuota_1_value numeric);
create table public.price_list_installment_segments(price_list_item_id uuid,installment_from int,installment_to int,quota_value numeric,stamp_value numeric default 0,sort_order int,source_label text);
alter table public.price_list_import_audit add column previous_snapshot_hash text;
create table public.profiles(id uuid primary key,role text);
insert into public.profiles values
 ('00000000-0000-4000-8000-000000000001','admin'),
 ('00000000-0000-4000-8000-000000000002','direccion'),
 ('00000000-0000-4000-8000-000000000003','supervisor');
