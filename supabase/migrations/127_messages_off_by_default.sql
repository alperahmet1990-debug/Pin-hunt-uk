-- ============================================================
-- Migration 127: "Allow messages" off by default for new accounts (#1164)
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor, then
-- the production copy under separate approval.
--
-- Decided 11 Dec 2026 (launch legal review, decision 17): safer contact
-- defaults. profiles.allow_messages has defaulted to true since 003. From
-- this migration, a new profile (created by handle_new_user, which sets only
-- id and display_name) starts with messages off.
--
--   - Existing accounts keep their current setting: no row is updated.
--   - allow_trade_requests is unchanged (still on), so a new collector can
--     still receive trade proposals, and trades keep their own messages.
--   - 066's checks are unchanged: a chat can't be STARTED with a collector
--     whose messages are off; existing chats carry on.
--   - The app tells the collector on Messages that their messages are off,
--     with a link to the setting (#1164).
--
-- Rollback:
--   alter table public.profiles alter column allow_messages set default true;
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'profiles' and column_name = 'allow_messages'
  ) or to_regprocedure('public.conversations_check_contact_preference()') is null then
    raise exception 'Migrations 003/066 are not applied. Nothing was changed.';
  end if;
end $$;

alter table public.profiles alter column allow_messages set default false;

-- Check (read only): expect allow_messages | false
-- select column_name, column_default from information_schema.columns
--  where table_schema = 'public' and table_name = 'profiles' and column_name = 'allow_messages';
