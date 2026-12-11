-- Migration 120 (per-copy readers): checks for the STAGING SQL editor after
-- applying it. Read only except section 2, which is rolled back.

-- 1. The three readers use the split columns (expected: true for each; the
--    shared list row is absent if 103/104 aren't applied).
select proname,
       prosrc like '%iso%' and prosrc not like '%''wanted''%' as uses_iso
  from pg_proc
 where pronamespace = 'public'::regnamespace
   and proname in ('get_potential_trades', 'get_collectors_nearby', 'get_shared_list')
 order by 1;

-- 2. As two staging TEST collectors (replace both uuids; the second needs a
--    public profile with a username). Before and after numbers should match
--    unless someone has an Owned + ISO pin. Rolled back.
begin;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001"}', true);
set local role authenticated;
select direction, count(*) from public.get_potential_trades(
  '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002') group by 1;
select username, for_trade_count, wanted_count, pins_they_have_i_want, pins_i_have_they_want
  from public.get_collectors_nearby('00000000-0000-0000-0000-000000000001', 25);
rollback;

-- 3. How many rows now behave differently from before (Owned + ISO).
select count(*) as owned_and_iso from public.user_pins where iso and total_owned_qty > 0;
