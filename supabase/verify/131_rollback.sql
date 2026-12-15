-- ============================================================
-- Rollback for migration 131 (allow split rows) → back to 119's temporary
-- no-split CHECK.
--
-- Never applied by an agent. Run in the SQL editor of the project where 131
-- was applied (staging first). Only possible while no split row exists:
-- once a collector has kept some copies and put others For Trade, the CHECK
-- can't come back without changing their collection, so this stops instead.
-- Turn PER_COPY_SPLITS off in the app first, so no new split rows arrive.
-- ============================================================

do $$
declare
  v_split integer;
begin
  if to_regclass('public.user_pins') is null
     or not exists (select 1 from information_schema.columns
                     where table_schema = 'public' and table_name = 'user_pins'
                       and column_name = 'for_trade_qty') then
    raise exception 'Migration 119 is not applied here. Nothing was changed.';
  end if;
  select count(*) into v_split from public.user_pins
   where for_trade_qty > 0 and for_trade_qty < total_owned_qty;
  if v_split > 0 then
    raise exception '% split rows exist; the no-split CHECK can''t come back. Nothing was changed.', v_split;
  end if;
end $$;

begin;

-- Locks the table, so no split row can be written between the count above
-- and the CHECK (the CHECK validates every row anyway).
alter table public.user_pins drop constraint if exists user_pins_no_split_yet;
alter table public.user_pins add constraint user_pins_no_split_yet
  check (for_trade_qty = 0 or for_trade_qty = total_owned_qty);

commit;

-- Check: 1 row.
select conname from pg_constraint
 where conrelid = 'public.user_pins'::regclass and conname = 'user_pins_no_split_yet';
