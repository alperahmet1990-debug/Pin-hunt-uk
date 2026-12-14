-- Migration 132 (account-deletion retention follow-ups): checks to run in the
-- STAGING SQL editor after applying it. Read only.

-- 1. The hold trigger moved from profiles to auth.users.
select tgname, tgrelid::regclass from pg_trigger
 where tgname in ('pinhunt_apply_moderation_holds', 'profiles_apply_moderation_holds');      -- 1 row: pinhunt_apply_moderation_holds on auth.users

-- 2. It sorts after the sign-up trigger that makes the profile.
select tgname from pg_trigger where tgrelid = 'auth.users'::regclass and not tgisinternal order by tgname;
--   on_auth_user_created comes before pinhunt_apply_moderation_holds

-- 3. The caller check exists and the app can't run it or the service functions.
select to_regprocedure('pinhunt_private.is_client_request()') is not null as helper,                      -- true
       has_function_privilege('authenticated', 'public.run_retention_purge(integer)', 'execute') as purge_app,        -- false
       has_function_privilege('authenticated', 'public.prepare_account_deletion(uuid)', 'execute') as prepare_app,    -- false
       has_function_privilege('service_role', 'public.run_retention_purge(integer)', 'execute') as purge_service;     -- true

-- 4. The functions 132 replaced use the caller check (each true).
select p.proname, pg_get_functiondef(p.oid) like '%is_client_request()%' as uses_check
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where (n.nspname, p.proname) in (('public','guard_conversation_message_retention'), ('public','guard_trade_retention'),
       ('public','guard_report_retention'), ('public','trades_party_removed'), ('public','user_reports_party_removed'),
       ('public','prepare_account_deletion'), ('public','run_retention_purge'))
 order by 1;                                                                                   -- 7 rows, all true

-- 5. The archive uses the deletion clock only when a collector is gone.
select pg_get_functiondef('pinhunt_private.archive_report()'::regprocedure) like '%v_closed_at%' as archive_132;  -- true

-- 6. The purge still runs every step (service role in the editor). Optional:
--    it deletes whatever is past its retention date, as the daily job would.
-- select public.run_retention_purge();
