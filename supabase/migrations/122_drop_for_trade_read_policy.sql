-- ============================================================
-- Migration 122: For Trade reads, step 2 of 2 (#1136; step 1 is 117)
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor first,
-- then the production copy
-- (supabase/verify/production-rollout/122_drop_for_trade_read_policy.PRODUCTION.sql).
-- Runbook (both steps): supabase/verify/117_RUNBOOK.md
--
-- What: drops the "user_pins_for_trade_read" policy (006). Afterwards a
-- signed-in user can only select their own user_pins rows
-- (user_pins_select_own, 002). Other collectors' For Trade listings are
-- reachable only through 117's functions (get_pin_trader_ids,
-- get_for_trade_inventory, get_collector_for_trade_pins). Every database
-- function that reads user_pins is security definer, so none depends on
-- this policy.
--
-- When (all true on 11 Dec 2026, apply after testers' phones have the
-- 11 Dec over-the-air update):
--   1. 117 is applied on staging and production.
--   2. App builds from API level 2 read For Trade listings through 117's
--      functions (those reads shipped before level 2).
--   3. Production requires API level 2 (client_requirements 'all' = 2,
--      set 11 Dec).
-- Builds from before the 11 Dec over-the-air update have no update-required
-- screen (it arrived with level 2), so they don't show one: their For Trade
-- lists are simply empty until they update. Nothing worse.
--
-- Realtime (013): user_pins stays in the supabase_realtime publication.
-- Realtime applies RLS to each event, so a client then only receives events
-- for its own rows. The trade screen's subscription to the other collector's
-- user_pins stops receiving their events; trades and trade_messages events
-- still refresh the screen.
--
-- PRE-CHECK (read only): the policy is there, and 117's functions too.
--   select count(*) from pg_policies where schemaname = 'public'
--      and tablename = 'user_pins' and policyname = 'user_pins_for_trade_read';  -- 1
--   select to_regprocedure('public.get_for_trade_inventory(text[], integer)') is not null;  -- true
--
-- VERIFY (after): supabase/verify/122_verify.sql, as a second test user.
--
-- ROLLBACK (restores the old, wider read):
--   create policy "user_pins_for_trade_read" on public.user_pins
--     for select to authenticated using (status = 'for_trade');
--   notify pgrst, 'reload schema';
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
  if to_regprocedure('public.get_for_trade_inventory(text[], integer)') is null
     or to_regprocedure('public.get_pin_trader_ids(text)') is null
     or to_regprocedure('public.get_collector_for_trade_pins(text)') is null then
    raise exception 'Migration 117 is not applied (For Trade read functions missing). Nothing was changed.';
  end if;
end $$;

begin;

drop policy if exists "user_pins_for_trade_read" on public.user_pins;

commit;

notify pgrst, 'reload schema';

-- Check: 0 rows.
select policyname from pg_policies
 where schemaname = 'public' and tablename = 'user_pins' and policyname = 'user_pins_for_trade_read';
