-- Migration 128 (what is kept after an account is deleted): checks to run in
-- the STAGING SQL editor after applying it. Read only. Expected results are
-- in the comments. The full behaviour (deletion, sign-up again, purge) is
-- checked locally by supabase/verify/128_verify.mjs; test a real deletion
-- with a throwaway staging account through the app.

-- 1. Columns and objects.
select table_name, column_name, is_nullable from information_schema.columns
 where table_schema = 'public'
   and (table_name, column_name) in (('conversation_messages','sender_deleted_at'), ('conversation_messages','text_cleared_at'),
                                     ('user_reports','account_deleted_at'), ('user_reports','reporter_id'), ('user_reports','reported_user_id'),
                                     ('trades','counterparty_deleted_at'), ('trades','initiator_id'), ('trades','recipient_id'))
 order by 1, 2;                                     -- 8 rows, all is_nullable = YES

select conrelid::regclass, conname, confdeltype from pg_constraint
 where conname in ('trades_initiator_id_fkey','trades_recipient_id_fkey',
                   'user_reports_reporter_id_fkey','user_reports_reported_user_id_fkey');
                                                    -- 4 rows, confdeltype = 'n' (set null)

select tgname from pg_trigger where tgname in ('profiles_apply_moderation_holds','guard_conversation_message_retention_trigger');
                                                    -- 2 rows

-- 2. Nobody but the service role runs the functions or reads the holds.
select has_function_privilege('authenticated', 'public.run_retention_purge(integer)', 'execute')      as purge_authenticated,  -- false
       has_function_privilege('service_role',  'public.run_retention_purge(integer)', 'execute')      as purge_service,        -- true
       has_function_privilege('authenticated', 'public.prepare_account_deletion(uuid)', 'execute')    as prepare_authenticated,-- false
       has_table_privilege('authenticated', 'public.moderation_holds', 'select')                      as holds_authenticated,  -- false
       has_table_privilege('anon', 'public.moderation_holds', 'select')                               as holds_anon;           -- false

-- 3. What the first purge would do (counts only). Messages from accounts
--    deleted before 128 start their 90 days at apply, so expect 0 now.
select
  (select count(*) from public.conversation_messages
    where sender_deleted_at < now() - interval '90 days' and text_cleared_at is null and sender_id is null and removed_at is null) as messages_due,  -- 0
  (select count(*) from public.conversation_messages where sender_id is null and sender_deleted_at is null) as senderless_without_clock,       -- 0
  (select count(*) from public.trades where counterparty_deleted_at < now() - interval '12 months') as trades_due,                              -- 0
  (select count(*) from public.user_reports where account_deleted_at < now() - interval '12 months') as reports_due,                            -- 0
  (select count(*) from public.moderation_holds where expires_at <= now()) as holds_due;                                                        -- 0

-- 4. pinhunt_private stays closed to clients (every migration since 077
--    revokes it; nothing grants it).
select has_schema_privilege('authenticated', 'pinhunt_private', 'usage') as private_authenticated,  -- false
       has_schema_privilege('anon', 'pinhunt_private', 'usage')          as private_anon;           -- false

-- 5. Kept trades (#1160): what a deletion keeps and clears, from the live
--    table. Check every 'cleared' column is fine to lose (free text, user
--    ids, anything not needed for the pins, dates and outcome) and every
--    'kept' one holds no personal details. A NOT NULL column that isn't on
--    the keep-list can't be cleared: it shows as 'NOT NULL, not cleared';
--    expect none apart from those on the keep-list.
select c.column_name, c.data_type,
       case when c.column_name = any (pinhunt_private.trade_keep_columns()) then 'kept'
            when c.is_nullable = 'YES' then 'cleared'
            else 'NOT NULL, not cleared' end as on_deletion
  from information_schema.columns c
 where c.table_schema = 'public' and c.table_name = 'trades'
 order by 3, 1;

-- 6. Foreign keys that could delete a kept trade, or that cascade from it.
--    Expect: trades -> auth.users/profiles only as 'n' (set null);
--    trade_items and trade_messages -> trades as 'c' (only when a trade is
--    deleted, i.e. by the purge or a waiting proposal); nothing else 'c'.
select conrelid::regclass as from_table, confrelid::regclass as to_table, conname, confdeltype
  from pg_constraint
 where contype = 'f' and (conrelid = 'public.trades'::regclass or confrelid = 'public.trades'::regclass)
 order by 1, 2;

-- 7. Moderator-removed messages from deleted accounts and their moderation
--    records, due 12 months after the deletion (expect 0 now).
select
  (select count(*) from public.conversation_messages
    where sender_deleted_at < now() - interval '12 months' and text_cleared_at is null
      and sender_id is null and removed_at is not null) as removed_messages_due,   -- 0
  (select count(*) from public.message_moderation_events e
     join public.conversation_messages m on m.id = e.message_id
    where m.sender_id is null and m.sender_deleted_at < now() - interval '12 months') as moderation_events_due;  -- 0

-- 8. Every trigger on trades and user_reports. Check that none but 128's
--    (trades_party_removed_trigger, user_reports_party_removed_trigger,
--    guard_trade_retention_trigger, guard_report_retention_trigger) would act
--    on the deletion update (clearing a collector's id
--    and the non-kept columns). Note any that write rows or raise errors.
select tgrelid::regclass as table_name, tgname, tgfoid::regprocedure as function,
       pg_get_triggerdef(oid) as definition
  from pg_trigger
 where not tgisinternal and tgrelid in ('public.trades'::regclass, 'public.user_reports'::regclass)
 order by 1, 2;

-- 9. The party checks hold for every row (expect 0 and 0).
select
  (select count(*) from public.trades
    where (initiator_id is null or recipient_id is null) and counterparty_deleted_at is null) as trades_missing_clock,  -- 0
  (select count(*) from public.user_reports
    where (reporter_id is null or reported_user_id is null) and account_deleted_at is null) as reports_missing_clock;  -- 0
