-- Migration 129 (scan records 90 days, account deletion records 24 months):
-- checks to run in the STAGING SQL editor after applying it. Read only.

-- 1. Indexes the purge uses.
select indexname from pg_indexes
 where indexname in ('contributor_ai_usage_created_at_idx', 'account_deletions_completed_at_idx');   -- 2 rows

-- 2. Still service role only.
select has_function_privilege('authenticated', 'public.run_retention_purge(integer)', 'execute') as authenticated,  -- false
       has_function_privilege('service_role',  'public.run_retention_purge(integer)', 'execute') as service;        -- true

-- 3. What the first purge would remove (counts only).
select
  (select count(*) from public.contributor_ai_usage where created_at < now() - interval '90 days')   as scan_records_due,
  (select count(*) from public.account_deletions  where status = 'completed' and coalesce(completed_at, requested_at) < now() - interval '24 months') as deletion_records_due;  -- 0 (none that old yet)

-- Signed-in users can't change the retention dates (2 rows).
select tgname from pg_trigger where tgname in ('guard_trade_retention_trigger', 'guard_report_retention_trigger');
