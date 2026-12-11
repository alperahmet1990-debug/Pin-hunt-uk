-- ============================================================
-- DEFERRED: DO NOT APPLY YET. Step 2 of migration 117.
--
-- This file is deliberately NOT in supabase/migrations, so it has no number
-- and nothing replays it. Applying it before the conditions below are met
-- empties the For Trade lists ("who has this", set traders, collector pages,
-- Find Trades) in every older app build.
--
-- Apply only when ALL of these are true:
--   1. 117 is applied on staging and production.
--   2. The app build whose repository reads For Trade listings through
--      117's functions (get_pin_trader_ids, get_for_trade_inventory,
--      get_collector_for_trade_pins) is live on the stores AND on the
--      preview update channel.
--   3. Older builds are blocked by an enforced minimum app version (or the
--      maintainer accepts that their For Trade lists go empty).
--
-- When ready:
--   - copy this file to supabase/migrations/<next free number>_drop_for_trade_read_policy.sql,
--   - add it to SOURCES in scripts/catalogue-gap/build-production-migrations.mjs
--     and run that script for the production copy,
--   - run supabase/verify/117_verify.mjs (it also checks this file),
--   - apply on staging, test the app, then production.
--
-- What it does:
--   Drops "user_pins_for_trade_read" (006). Afterwards a signed-in user can
--   only select their own user_pins rows (user_pins_select_own, 002). Other
--   collectors' listings are reachable only through 117's functions.
--
-- Realtime (013): user_pins stays in the supabase_realtime publication.
--   Realtime applies RLS to each event, so after this drop a client only
--   receives events for its own rows. The trade screen's subscription to the
--   other collector's user_pins (app/trade/[id].tsx) then simply stops
--   receiving their events; trades and trade_messages events still refresh
--   the screen. Optional tidy-up in the same release: drop that subscription
--   in the app, or remove user_pins from the publication:
--     alter publication supabase_realtime drop table public.user_pins;
--
-- ROLLBACK (restores the old, wider read):
--   create policy "user_pins_for_trade_read" on public.user_pins
--     for select to authenticated using (status = 'for_trade');
--
-- VERIFY (expect 0 rows):
--   select policyname from pg_policies
--    where schemaname = 'public' and tablename = 'user_pins'
--      and policyname = 'user_pins_for_trade_read';
-- ============================================================

begin;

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

drop policy if exists "user_pins_for_trade_read" on public.user_pins;

commit;

notify pgrst, 'reload schema';
