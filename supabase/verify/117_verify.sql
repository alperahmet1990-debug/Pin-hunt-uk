-- ============================================================
-- 117 check on STAGING, as a signed-in second test user. Read only: the
-- whole script runs in one transaction and rolls back.
-- Replace <VIEWER_UUID> with a staging test account's id (not the account
-- that lists the For Trade pins). Run after 117 in the SQL editor.
-- Each select prints one row; every "ok" column should be true.
-- ============================================================

begin;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"<VIEWER_UUID>","role":"authenticated"}', true);

-- 1. Private details on other collectors' rows: none readable (expect ok = true).
select count(*) = 0 as ok, 'no private details on others'' rows' as check_name
  from public.user_pins
 where user_id <> auth.uid()
   and (notes is not null or purchase_price_gbp is not null
        or current_value_gbp is not null or acquired_date is not null);

-- 2. The functions return public fields only (inspect the column names).
select * from public.get_for_trade_inventory(null, 5);
select * from public.get_collector_for_trade_pins('<A_USERNAME_WITH_FOR_TRADE_PINS>');
select * from public.get_pin_trader_ids('<A_PINHUNT_ID_LISTED_FOR_TRADE>');

-- 3. The caller's own listings never appear in the inventory (expect ok = true).
select count(*) = 0 as ok, 'own listings left out' as check_name
  from public.get_for_trade_inventory(null, 500) where trader_id = auth.uid();

-- 4. Writing a note on your own row is refused (expect the 22023 error
--    "Private pin details can't be saved on a collection row.").
--    Uncomment to try; it stops the script, which then needs: rollback;
-- update public.user_pins set notes = 'test' where user_id = auth.uid();

rollback;
