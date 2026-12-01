-- ============================================================
-- Migration 097: anonymous callers can't execute the coverage summary and set totals
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor first,
-- then the production copy (supabase/verify/production-rollout/
-- 097_coverage_revoke_anon.PRODUCTION.sql). Run AFTER 091.
-- Rollback: supabase/verify/097_rollback.sql.
--
-- Why: catalogue_coverage_page already revokes EXECUTE from anon (088/089/091).
-- catalogue_coverage_summary and catalogue_coverage_set_totals (077, 091) only
-- revoke from PUBLIC. On Supabase, default privileges on the public schema
-- grant EXECUTE to anon directly, so anon may still call these two SECURITY
-- DEFINER functions, kept out only by pinhunt_private.coverage_allowed()
-- (security reviews on #830).
--
-- What: revoke EXECUTE from anon on those two functions. Nothing else changes:
-- no function body, search_path, signature, table, row or policy. The app
-- only calls them signed in (authenticated), which keeps its grant.
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
end $$;

begin;

revoke all on function public.catalogue_coverage_summary(integer, text, text, text, text[], text) from anon;
revoke all on function public.catalogue_coverage_set_totals(text[]) from anon;

notify pgrst, 'reload schema';

commit;

-- ── Verification ──────────────────────────────────────────────────────────────
--   select has_function_privilege('anon', 'public.catalogue_coverage_summary(integer, text, text, text, text[], text)', 'execute');      -- false
--   select has_function_privilege('anon', 'public.catalogue_coverage_set_totals(text[])', 'execute');                                      -- false
--   select has_function_privilege('anon', 'public.catalogue_coverage_page(text[], text, text, integer, text, text, text, integer, integer, text)', 'execute'); -- false (already)
--   select has_function_privilege('authenticated', 'public.catalogue_coverage_summary(integer, text, text, text, text[], text)', 'execute'); -- true
--   select has_function_privilege('authenticated', 'public.catalogue_coverage_set_totals(text[])', 'execute');                             -- true
--   Then, signed in as a contributor: Contribute pictures shows its facet counts
--   and the set totals in section headers as before.
-- ============================================================
-- End of migration 097.
-- ============================================================
