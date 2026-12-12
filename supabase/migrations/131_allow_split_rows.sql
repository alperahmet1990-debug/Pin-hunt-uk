-- ============================================================
-- Migration 131: allow split rows (#1098 part 2b; deferred step of 119)
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor first,
-- then the production copy
-- (supabase/verify/production-rollout/131_allow_split_rows.PRODUCTION.sql).
-- Check afterwards: supabase/verify/131_verify.sql.
--
-- What: drops the temporary user_pins_no_split_yet CHECK from 119, so a
-- collector can keep some copies of a pin and put others For Trade.
-- set_user_pin_holding (119) stops answering PH_SPLIT_NOT_ENABLED once the
-- CHECK is gone; nothing else changes.
--
-- When (the guard checks 1–3):
--   1. 119 is applied (set_user_pin_holding, the per-copy columns).
--   2. #1092 step 2 is applied: migration 122 (no user_pins_for_trade_read).
--   3. The minimum API level is at least 2 (client_requirements 'all', 118).
--   4. The app release that writes split rows (API level 3, PER_COPY_SPLITS
--      on) can ship before or after this. Until this runs it shows "not
--      available yet".
-- After the level-3 release is on testers' phones, raise the minimum to 3
-- (client_requirements 'all' = 3): level-2 builds read a split row as all
-- copies For Trade, and saving from one would undo the split.
--
-- PRE-CHECK (read only):
--   select count(*) from pg_constraint
--    where conrelid = 'public.user_pins'::regclass and conname = 'user_pins_no_split_yet';  -- 1
--
-- ROLLBACK, only while no split row exists:
--   select count(*) from public.user_pins
--    where for_trade_qty > 0 and for_trade_qty < total_owned_qty;   -- must be 0
--   alter table public.user_pins add constraint user_pins_no_split_yet
--     check (for_trade_qty = 0 or for_trade_qty = total_owned_qty);
-- ============================================================

do $$
declare
  v_min integer;
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
  if to_regprocedure('public.set_user_pin_holding(text, integer, integer, boolean, text)') is null
     and not exists (select 1 from pg_proc where proname = 'set_user_pin_holding'
                      and pronamespace = 'public'::regnamespace) then
    raise exception 'Migration 119 is not applied. Nothing was changed.';
  end if;
  if exists (select 1 from pg_policies
              where schemaname = 'public' and tablename = 'user_pins'
                and policyname = 'user_pins_for_trade_read') then
    raise exception 'Migration 122 (#1092 step 2) is not applied yet. Apply it first. Nothing was changed.';
  end if;
  if to_regclass('public.client_requirements') is null then
    raise exception 'Migration 118 (client_requirements) is not applied. Nothing was changed.';
  end if;
  execute 'select coalesce((select min_api_level from public.client_requirements where platform = ''all''), 1)' into v_min;
  if v_min < 2 then
    raise exception 'The minimum API level is below 2 (client_requirements, 118). Nothing was changed.';
  end if;
end $$;

begin;

alter table public.user_pins drop constraint if exists user_pins_no_split_yet;

commit;

-- Check: 0 rows.
select conname from pg_constraint
 where conrelid = 'public.user_pins'::regclass and conname = 'user_pins_no_split_yet';
