-- Migration 131 (allow split rows): checks to run in the STAGING SQL editor
-- after applying it. Read only; rolls back.

-- 1. The temporary CHECK is gone (0 rows).
select conname from pg_constraint
 where conrelid = 'public.user_pins'::regclass and conname = 'user_pins_no_split_yet';

-- 2. The other per-copy CHECKs from 119 are still there (5 rows).
select conname from pg_constraint
 where conrelid = 'public.user_pins'::regclass and conname like 'user_pins_%_check'
   and pg_get_constraintdef(oid) ~ '(for_trade_qty|total_owned_qty|iso_note)'
 order by 1;

-- 3. Split rows so far (expect 0 until a level-3 build saves one).
select count(*) as split_rows from public.user_pins
 where for_trade_qty > 0 and for_trade_qty < total_owned_qty;

-- Then in a level-3 build on staging: Manage Collection on a pin with 2+
-- copies, put 1 For Trade, and check "who has this For Trade" lists it while
-- the collection still shows the kept copy.
