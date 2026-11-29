-- ============================================================
-- Migration 089: cap catalogue_coverage_page page size for non-admin callers (#796)
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor first,
-- then the production copy (supabase/verify/production-rollout/
-- 089_coverage_page_limit.PRODUCTION.sql). Run AFTER 088.
-- Rollback: supabase/verify/089_rollback.sql (restores 088's function).
--
-- Why: catalogue_coverage_page (077, 088) returns up to 1000 rows per call.
-- That is fine while catalogue_contributions is admin/contributor only, but
-- before the flag is opened to everyone each call should stay page-sized.
--
-- What (same signature as 088, so a plain replace; no drop):
--   - Non-admin callers get at most 240 rows per call. That is the app's page
--     size (Contribute pictures pages 240, the Home strip asks for 24, and
--     id look-ups are chunked to 240 from this release). Admins (profiles.is_admin)
--     and the service role keep 1000.
--   - search_path narrowed from 077's "public, pinhunt_private, extensions,
--     pg_temp" to "pg_catalog, pinhunt_private, pg_temp" (security review on
--     #784). Every reference in the body is schema-qualified
--     (pinhunt_private.*, public.is_admin, auth.role), and coverage_where,
--     which builds the WHERE clause, has its own search_path.
--   - Body, gate (coverage_allowed), filters, p_sort, returned columns and
--     grants are 088's, unchanged.
--
-- No table, column, row or policy changes. RLS is untouched.
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
end $$;

begin;

create or replace function public.catalogue_coverage_page(
  p_ids text[] default null,
  p_query text default null,
  p_filter text default 'all',
  p_year integer default null,
  p_origin text default null,
  p_character text default null,
  p_set text default null,
  p_offset integer default 0,
  p_limit integer default 240,
  p_sort text default 'set'
)
returns table (
  pinhunt_id text, title text, set_name text, release_year integer, edition_type text,
  image_url text, image_source text, pending_count integer, my_status text, origin text,
  main_character text, all_characters text, catalogue_source text, needs_back_image boolean,
  missing_fields text[], total bigint
)
language plpgsql stable security definer
set search_path = pg_catalog, pinhunt_private, pg_temp
as $fn$
declare
  -- Admins and the service role page up to 1000 rows; everyone else up to 240.
  v_max integer := case
    when coalesce(auth.role(), '') = 'service_role' or coalesce(public.is_admin(), false) then 1000
    else 240
  end;
begin
  if not pinhunt_private.coverage_allowed() then return; end if;
  return query execute
    'select v.pinhunt_id, v.title, v.set_name, v.release_year, v.edition_type, v.image_url, v.image_source,'
    ' v.pending_count, v.my_status, v.origin, v.main_character, v.all_characters, v.catalogue_source,'
    ' v.needs_back_image, v.missing_fields, count(*) over ()'
    ' from pinhunt_private.catalogue_coverage v where '
    || pinhunt_private.coverage_where(p_ids, p_query, p_filter, p_year, p_origin, p_character, p_set)
    || case when p_sort = 'newest'
         then ' order by v.pinhunt_id desc'
         else ' order by v.set_name, v.title, v.pinhunt_id'
       end
    || format(' offset %s limit %s',
              greatest(coalesce(p_offset, 0), 0), least(greatest(coalesce(p_limit, 240), 1), v_max));
end
$fn$;

revoke all on function public.catalogue_coverage_page(text[], text, text, integer, text, text, text, integer, integer, text) from public;
revoke all on function public.catalogue_coverage_page(text[], text, text, integer, text, text, text, integer, integer, text) from anon;
grant execute on function public.catalogue_coverage_page(text[], text, text, integer, text, text, text, integer, integer, text) to authenticated, service_role;

-- Delivered on commit.
notify pgrst, 'reload schema';

commit;

-- ── Verification ──────────────────────────────────────────────────────────────
--   select proconfig from pg_proc where proname = 'catalogue_coverage_page';
--     -- {"search_path=pg_catalog, pinhunt_private, pg_temp"}
--   select has_function_privilege('anon', 'public.catalogue_coverage_page(text[], text, text, integer, text, text, text, integer, integer, text)', 'execute');
--     -- false
--   As a contributor (app or a contributor's JWT) and as an admin, call with
--   p_limit = 1000 and p_filter = 'all': the contributor gets 240 rows, the
--   admin up to 1000; both report the same `total`.
-- ============================================================
-- End of migration 089.
-- ============================================================
