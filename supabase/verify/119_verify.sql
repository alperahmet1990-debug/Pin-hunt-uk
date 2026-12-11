-- Migration 119 (per-copy inventory, expand): checks to run in the STAGING
-- SQL editor after applying it. Read only except section 3, which runs inside
-- a transaction that is rolled back. Expected results are in the comments.

-- 1. Parity: the legacy view of every row matches the split columns.
select count(*) filter (where status is distinct from case when for_trade_qty > 0 then 'for_trade'
                                                            when total_owned_qty > 0 then 'owned'
                                                            else 'wanted' end)                     as status_off,     -- 0
       count(*) filter (where status in ('owned','for_trade') and quantity <> total_owned_qty)     as quantity_off,   -- 0
       count(*) filter (where for_trade_qty > 0 and for_trade_qty < total_owned_qty)               as split_rows,     -- 0 (no-split CHECK)
       count(*) filter (where iso and total_owned_qty > 0)                                         as owned_and_iso,  -- 0 right after apply
       count(*)                                                                                     as total_rows
  from public.user_pins;

-- 2. Objects in place.
select conname from pg_constraint
 where conrelid = 'public.user_pins'::regclass and (conname like 'user_pins_%_check' or conname = 'user_pins_no_split_yet')
 order by 1;                                                                -- includes the 5 new CHECKs and user_pins_no_split_yet
select tgname from pg_trigger
 where tgrelid = 'public.user_pins'::regclass and not tgisinternal order by 1;
                                                                            -- user_pins_clear_location_when_emptied, user_pins_sync_holding,
                                                                            -- user_pins_updated_at (+ 117's guard if applied); NOT ..._when_wanted
select has_function_privilege('anon', 'public.set_user_pin_holding(text, integer, integer, boolean, text)', 'execute');          -- false
select has_function_privilege('authenticated', 'public.set_user_pin_holding(text, integer, integer, boolean, text)', 'execute'); -- true

-- 3. As a signed-in TEST collector (replace the uuid with a staging test
--    account and the pin id with a verified catalogue pin). Rolled back.
begin;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000000"}', true);
set local role authenticated;
select public.set_user_pin_status('PHUK-00000001', 'owned', 3);
select status, quantity, total_owned_qty, for_trade_qty, iso from public.user_pins
 where user_id = auth.uid() and pin_id = (select id from public.pins where pinhunt_id = 'PHUK-00000001');  -- owned, 3, 3, 0, false
select public.set_user_pin_holding('PHUK-00000001', 3, 0, true, 'upgrade');
select status, quantity, total_owned_qty, iso, iso_note from public.user_pins
 where user_id = auth.uid() and pin_id = (select id from public.pins where pinhunt_id = 'PHUK-00000001');  -- owned, 3, 3, true, upgrade
select public.set_user_pin_holding('PHUK-00000001', 3, 1, false, null);                                  -- ERROR PH_SPLIT_NOT_ENABLED
rollback;
