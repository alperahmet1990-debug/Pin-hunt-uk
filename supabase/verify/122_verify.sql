-- ============================================================
-- 122 check on STAGING, as a signed-in second test user. Read only: the
-- whole script runs in one transaction and rolls back.
-- Replace <VIEWER_UUID> with a staging test account's id that is NOT the
-- account listing For Trade pins. Run after 122 in the SQL editor.
-- Every "ok" column should be true.
-- ============================================================

begin;

-- 0. The policy is gone (run as the editor's own role).
select count(*) = 0 as ok, 'policy dropped' as check_name
  from pg_policies where schemaname = 'public' and tablename = 'user_pins'
   and policyname = 'user_pins_for_trade_read';

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"<VIEWER_UUID>","role":"authenticated"}', true);

-- 1. Other collectors' rows can't be selected directly.
select count(*) = 0 as ok, 'no direct reads of others'' rows' as check_name
  from public.user_pins where user_id <> auth.uid();

-- 2. Own rows still can (expect ok = true if this account has any pins).
select count(*) > 0 as ok, 'own rows readable' as check_name
  from public.user_pins where user_id = auth.uid();

-- 3. For Trade listings still come through 117's functions (expect rows).
select count(*) > 0 as ok, 'For Trade inventory still listed' as check_name
  from public.get_for_trade_inventory(null, 500);

rollback;

-- Then in the app on staging, signed in as the second account: a pin's "who
-- has this For Trade", a set's traders, a collector's page and Find Trades
-- still list pins.
