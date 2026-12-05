-- ============================================================
-- Migration 102: bounded catalogue search for the Bulk Image Matcher
--
-- Never applied by an agent. STAGING first, in the Supabase SQL editor; the
-- guard below stops on any other project. Production gets it (with its own
-- guard) before the matcher runs there.
--
-- Why: the matcher looks for candidate pins with many searches per photo
-- (character, character + keyword, character within a set, printed text),
-- each with status = 'active', maybe a collection, and a limit of 30-120.
-- They went through search_catalogue_pins (076), a plpgsql function that
-- returns every pin matching the words or character before any of those
-- filters, the ordering or the limit apply. "Mickey Mouse" alone matches
-- thousands of pins, and every one of them is read in full (including its
-- jsonb columns), stored, filtered and sorted, only to keep 30. On staging
-- this drained the Disk IO budget on 5 Dec 2026.
--
-- What: search_catalogue_pins_bounded() builds the same word and character
-- match as 076 and adds the matcher's filters (archived pins left out,
-- status, collection), the same ordering (title, id) and the limit to the
-- one query, so Postgres can use the collection index and keeps only the
-- top rows. Results are the same as the old path for the same filters.
-- 076 is unchanged: collector search, paging and counts still use it.
--
-- Service role only (the API's matcher); security invoker, so the service
-- role's RLS bypass applies and the trigram indexes (075) are used.
--
-- Purely additive: one function and its grants. Safe to re-run.
--
-- Rollback:
--   drop function if exists public.search_catalogue_pins_bounded(text[], text, text, text, boolean, integer);
--   notify pgrst, 'reload schema';
--   (the API falls back to search_catalogue_pins automatically)
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
end $$;

-- p_tokens, p_character: as search_catalogue_pins (076).
-- p_status:            pins.status must equal it (null: any).
-- p_collection:        pins.collection must equal it (null: any).
-- p_include_archived:  false leaves out archived pins, as the app's search
--                      does (archived_at set, or catalogue_status 'archived').
-- p_limit:             1 to 1000 rows, ordered by title, then id.
create or replace function public.search_catalogue_pins_bounded(
  p_tokens           text[]  default '{}',
  p_character        text    default null,
  p_status           text    default null,
  p_collection       text    default null,
  p_include_archived boolean default false,
  p_limit            integer default 50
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
  v_char text := nullif(trim(coalesce(p_character, '')), '');
begin
  if p_limit is null or p_limit < 1 or p_limit > 1000 then
    raise exception 'p_limit must be from 1 to 1000';
  end if;

  if not coalesce(p_include_archived, false) then
    v_sql := v_sql || ' and p.archived_at is null and (p.catalogue_status is null or p.catalogue_status <> ''archived'')';
  end if;
  if p_status is not null then
    v_sql := v_sql || format(' and p.status = %L', p_status);
  end if;
  if p_collection is not null then
    v_sql := v_sql || format(' and p.collection = %L', p_collection);
  end if;

  -- Every word must match one of the nine fields (as 076).
  for v_word in
    select w from unnest(coalesce(p_tokens, '{}')) as w where length(trim(w)) > 0
  loop
    v_pattern := '%' || replace(replace(replace(trim(v_word), '\', '\\'), '%', '\%'), '_', '\_') || '%';
    v_sql := v_sql || ' and (' ||
      (select string_agg(format('p.%I ilike %L', c, v_pattern), ' or ') from unnest(v_cols) as c) || ')';
  end loop;

  -- Character (as 076): all_characters, main_character or the pin_characters junction.
  if v_char is not null then
    v_pattern := '%' || replace(replace(replace(v_char, '\', '\\'), '%', '\%'), '_', '\_') || '%';
    v_sql := v_sql || format(
      ' and p.id in (select id from public.pins where all_characters ilike %1$L'
      ' union select id from public.pins where main_character ilike %1$L'
      ' union select pc.pin_id from public.pin_characters pc join public.characters c on c.id = pc.character_id'
      ' where c.name ilike %1$L)', v_pattern);
  end if;

  return query execute v_sql || format(' order by p.title, p.id limit %s', p_limit);
end
$fn$;

revoke all on function public.search_catalogue_pins_bounded(text[], text, text, text, boolean, integer) from public, anon, authenticated;
grant execute on function public.search_catalogue_pins_bounded(text[], text, text, text, boolean, integer) to service_role;

notify pgrst, 'reload schema';

-- ── Verification (staging; run each line on its own) ──────────────────────────
-- (Compare with the API, not with 076 here: in the SQL editor 076 applies the
-- collector visibility rule, while this function sees every pin, as the
-- service role does.)
--   select pinhunt_id, title from search_catalogue_pins_bounded(array['stitch'], null, 'active', null, false, 30);  -- 30 rows, by title
--   select count(*) from search_catalogue_pins_bounded('{}', 'Mickey', 'active', null, false, 120);   -- 120
--   select count(*) from search_catalogue_pins_bounded(array['zzzzqx'], null, 'active', null, false, 30); -- 0
-- ============================================================
-- End of migration 102.
-- ============================================================
