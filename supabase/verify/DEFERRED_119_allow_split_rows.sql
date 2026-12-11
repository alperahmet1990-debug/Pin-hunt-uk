-- ============================================================
-- DEFERRED (not a migration, never applied by an agent): allow split rows.
--
-- Drops the temporary user_pins_no_split_yet CHECK from migration 119, so a
-- collector can keep some copies of a pin and trade others.
--
-- Apply ONLY after all of these, in both projects:
--   1. Migration 117 is applied (For Trade reads through functions).
--   2. #1092 step 2 is applied (DEFERRED_drop_for_trade_read_policy.sql):
--      the direct For Trade read policy (006) is gone. Until then a split
--      row would show a collector's kept copies to others.
--   3. The minimum API level (migration 118, client_requirements) is at
--      least 2, so builds still using the direct read path are retired.
-- The per-copy app release (API level 3, #1098) is what starts writing
-- split rows; it can ship before this, and shows "not available yet"
-- (PH_SPLIT_NOT_ENABLED) until this runs.
--
-- ROLLBACK: only while no split row exists:
--   alter table public.user_pins add constraint user_pins_no_split_yet
--     check (for_trade_qty = 0 or for_trade_qty = total_owned_qty);
-- ============================================================

begin;

do $$
begin
  if exists (select 1 from pg_policies
              where schemaname = 'public' and tablename = 'user_pins'
                and policyname = 'user_pins_for_trade_read') then
    raise exception 'The direct For Trade read policy (006) still exists. Apply #1092 step 2 first. Nothing was changed.';
  end if;
end $$;

alter table public.user_pins drop constraint if exists user_pins_no_split_yet;

commit;
