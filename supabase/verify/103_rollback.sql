-- ============================================================
-- Rollback for migration 103 (opt-in public ISO / For Trade pages, #147).
--
-- Never applied by an agent. Run in the SQL editor of the project where 103
-- was applied. Removes get_shared_list and the two opt-in columns, so every
-- public list page answers 404 at once. Collectors' opt-in choices are lost;
-- nothing else (pins, collections, profiles' other columns) changes.
-- ============================================================

begin;

drop function if exists public.get_shared_list(text, text);

alter table public.profiles
  drop column if exists share_iso_list,
  drop column if exists share_trade_list;

notify pgrst, 'reload schema';

commit;
