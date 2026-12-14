-- Migration 130 (closed reports kept 12 months): checks to run in the
-- STAGING SQL editor after applying it. Read only.

-- 1. Objects.
select to_regclass('public.report_archive') is not null as archive_table;                          -- true
select tgname from pg_trigger
 where tgname in ('post_reports_archive', 'comment_reports_archive', 'user_reports_archive',
                  'post_reports_set_author', 'comment_reports_set_author') order by 1;             -- 5 rows

-- 2. Nobody but admins reads the archive, and nobody writes it from the app.
select has_table_privilege('authenticated', 'public.report_archive', 'select') as select_granted,  -- true (admins only, by policy)
       has_table_privilege('authenticated', 'public.report_archive', 'insert') as insert_granted,  -- false
       has_table_privilege('authenticated', 'public.report_archive', 'delete') as delete_granted,  -- false
       has_table_privilege('anon', 'public.report_archive', 'select')          as anon_select;     -- false
select policyname from pg_policies where tablename = 'report_archive';                              -- report_archive_select_admin

-- 3. Existing reports have their author.
select (select count(*) from public.post_reports where author_id is null)    as post_reports_without_author,     -- 0 unless the author's account is gone
       (select count(*) from public.comment_reports where author_id is null) as comment_reports_without_author;  -- same

-- 4. Then, in the app on staging as an admin: dismiss a test report and check
--    it appears here (read only):
--    select kind, outcome, closed_at from public.report_archive order by closed_at desc limit 5;

-- Clients can't change a report after it is made (no update policy on the
-- report tables), so author_id stays as the trigger set it. Expect 0 rows.
select tablename, policyname from pg_policies
 where schemaname = 'public' and tablename in ('post_reports', 'comment_reports')
   and cmd in ('UPDATE', 'ALL');

-- Archive failures since the last purge (expect 0).
select n, last_at from pinhunt_private.report_archive_failures;
