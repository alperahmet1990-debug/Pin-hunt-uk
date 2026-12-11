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
