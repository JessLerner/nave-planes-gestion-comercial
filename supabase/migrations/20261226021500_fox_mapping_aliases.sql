-- A Fox identity still has one mapping (primary key fox_user_key).
-- Multiple Fox identities may point to a Legajo after explicit confirmation
-- in the mapping API, which serializes these writes on the Legajo row.
begin;
create index fox_user_mappings_staff_member_idx
  on public.fox_user_mappings(staff_member_id)
  where staff_member_id is not null;
drop index public.fox_user_mappings_staff_member_unique;
commit;

-- Rollback: first restore the previous Worker. Keep the compatible index
-- while confirmed aliases exist. Restore the unique index only after an
-- authorized reconciliation verifies no Legajo has multiple Fox identities.
