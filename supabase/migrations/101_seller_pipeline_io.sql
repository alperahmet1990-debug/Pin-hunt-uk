-- ============================================================
-- Migration 101: less disk IO for the seller pipeline and the Bulk Image Matcher
--
-- Never applied by an agent. STAGING first, in the Supabase SQL editor; the
-- guard below stops on any other project. Production gets it (with its own
-- guard) before the matcher and seller pipeline run there.
--
-- Why: staging ran out of its Disk IO budget on 5 Dec 2026 while the nightly
-- seller run and a manual matcher run were working
-- (docs/launch-audit/11-staging-disk-io-2026-12-05.md, git-ignored). Two
-- query patterns read far more than they need:
--
--   1. seller_photos has no index on bulk_item_id or item_id. The matcher,
--      drafts, publish (bulk_item_id) and the nightly re-match and variations
--      steps (item_id, once per listing) each read the whole table.
--   2. search_catalogue_pins (076) is plpgsql returning setof pins, so it
--      builds every matching pin before PostgREST applies the caller's
--      status filter and limit: a broad word reads thousands of full pins
--      rows per call. The app's collector search needs that shape (it adds
--      filters, ordering, paging and counts on top), so it stays as it is.
--      The seller scripts only want a few hundred active pins, so they get
--      search_catalogue_pins_limited, which applies status and the limit
--      inside the query and can stop early.
--
-- What: two indexes and one new function. No data, policy or existing
-- function changes. Safe to re-run.
--
-- The bulk_item_id index is the same one as the draft 100_seller_photos_bulk_item_index.sql
-- (same name, "if not exists"), so applying either or both is fine.
--
-- Rollback:
--   drop index if exists seller_photos_bulk_item_idx;
--   drop index if exists seller_photos_item_idx;
--   drop function if exists public.search_catalogue_pins_limited(text[], integer, boolean);
--   notify pgrst, 'reload schema';
--   (the scripts fall back to search_catalogue_pins automatically)
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
end $$;

-- 1. seller_photos lookups (31k rows on staging, 5 Dec 2026). Writes to
--    seller_photos wait for the few seconds each build takes.
create index if not exists seller_photos_bulk_item_idx
  on seller_photos (bulk_item_id) where bulk_item_id is not null;

create index if not exists seller_photos_item_idx
  on seller_photos (item_id);

-- 2. Word search for the seller scripts (service role only). Same word rule as
--    search_catalogue_pins: every word must match one of the nine fields,
--    matched literally. Status and the limit are part of the query, so the
--    executor stops once it has p_limit rows. Security invoker: the service
--    role bypasses RLS, so the trigram indexes (075) are used.
create or replace function public.search_catalogue_pins_limited(
  p_tokens      text[]  default '{}',
  p_limit       integer default 300,
  p_active_only boolean default true
)
returns setof public.pins
language plpgsql
stable
security invoker
set search_path = public, extensions, pg_temp
as $fn$
declare
  v_cols constant text[] := array['title', 'brand', 'collection', 'main_character', 'all_characters',
                                  'search_aliases', 'normalised_series', 'main_subject', 'release_scope'];
  v_sql text := 'select p.* from public.pins p where true';
  v_word text;
  v_pattern text;
  v_words integer := 0;
begin
  if p_limit is null or p_limit < 1 or p_limit > 1000 then
    raise exception 'p_limit must be from 1 to 1000';
  end if;

  if p_active_only then
    v_sql := v_sql || ' and p.status = ''active''';
  end if;

  for v_word in
    select w from unnest(coalesce(p_tokens, '{}')) as w where length(trim(w)) > 0
  loop
    v_words := v_words + 1;
    v_pattern := '%' || replace(replace(replace(trim(v_word), '\', '\\'), '%', '\%'), '_', '\_') || '%';
    v_sql := v_sql || ' and (' ||
      (select string_agg(format('p.%I ilike %L', c, v_pattern), ' or ') from unnest(v_cols) as c) || ')';
  end loop;

  -- No words would mean "the first p_limit pins": never what a caller wants.
  if v_words = 0 then
    return;
  end if;

  return query execute v_sql || format(' limit %s', p_limit);
end
$fn$;

revoke all on function public.search_catalogue_pins_limited(text[], integer, boolean) from public, anon, authenticated;
grant execute on function public.search_catalogue_pins_limited(text[], integer, boolean) to service_role;

notify pgrst, 'reload schema';

-- ── Verification (staging) ────────────────────────────────────────────────────
--   select indexname from pg_indexes where tablename = 'seller_photos'
--     and indexname in ('seller_photos_bulk_item_idx', 'seller_photos_item_idx');          -- 2 rows
--   explain select id from seller_photos where item_id = gen_random_uuid();                -- Index Scan using seller_photos_item_idx
--   select count(*) from search_catalogue_pins_limited(array['stitch'], 300);             -- 300 (076 returns ~4,767)
--   select count(*) from search_catalogue_pins_limited(array['zzzzqx'], 300);             -- 0
--   select count(*) from search_catalogue_pins_limited('{}', 300);                         -- 0
-- ============================================================
-- End of migration 101.
-- ============================================================
