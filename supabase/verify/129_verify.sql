-- Migration 129 (scan records 90 days, account deletion records 24 months):
-- checks to run in the STAGING SQL editor after applying it. Read only.

-- 1. Indexes the purge uses.
select indexname from pg_indexes
 where indexname in ('contributor_ai_usage_created_at_idx', 'account_deletions_requested_at_idx');   -- 2 rows

-- 2. Still service role only.
select has_function_privilege('authenticated', 'public.run_retention_purge(integer)', 'execute') as authenticated,  -- false
       has_function_privilege('service_role',  'public.run_retention_purge(integer)', 'execute') as service;        -- true

-- 3. What the first purge would remove (counts only).
select
  (select count(*) from public.contributor_ai_usage where created_at < now() - interval '90 days')   as scan_records_due,
  (select count(*) from public.account_deletions  where requested_at < now() - interval '24 months') as deletion_records_due;  -- 0 (none that old yet)
