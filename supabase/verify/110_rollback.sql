-- ============================================================
-- Rollback for migration 110 → back to 109 (and 076 for the list).
--
-- Never applied by an agent. Run in the SQL editor of the project where 110
-- was applied (staging first). It:
--   1. puts catalogue_browse_facets back exactly as in 109 (literal word
--      matching), with its grants;
--   2. drops catalogue_browse_search and pinhunt_private.catalogue_search_sql.
-- search_catalogue_pins (076) was not changed by 110, so it needs nothing.
-- The app notices catalogue_browse_search is missing and goes back to
-- search_catalogue_pins (076) with the set order on its own: no app update.
-- No table, row, policy or index changes.
-- ============================================================

begin;

create or replace function public.catalogue_browse_facets(
  p_tokens text[] default '{}',
  p_set text default null,
  p_year integer default null,
  p_editions text[] default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, extensions, pg_temp
as $fn$
declare
  v_cols constant text[] := array['title', 'brand', 'collection', 'main_character', 'all_characters',
                                  'search_aliases', 'normalised_series', 'main_subject', 'release_scope'];
  v_base text := 'select p.collection, p.release_year, p.edition_type from public.pins p'
    || ' where p.verification_status = ''verified'' and p.is_searchable = true'
    || ' and p.archived_at is null'
    || ' and (p.catalogue_status is null or p.catalogue_status <> ''archived'')'
    || ' and p.collection is not null';
  v_word text;
  v_pattern text;
  v_editions text[];
  v_set_cond text := 'true';
  v_year_cond text := 'true';
  v_edition_cond text := 'true';
  v_result jsonb;
begin
  -- Every word must match one of the nine fields (as 076).
  -- Bounded (anon can call this): at most 8 words of at most 64 characters.
  for v_word in
    select left(trim(w), 64) from unnest(coalesce(p_tokens, '{}')) with ordinality as t(w, n)
    where length(trim(w)) > 0 and n <= 8
  loop
    v_pattern := '%' || replace(replace(replace(v_word, '\', '\\'), '%', '\%'), '_', '\_') || '%';
    v_base := v_base || ' and (' ||
      (select string_agg(format('p.%I ilike %L', c, v_pattern), ' or ') from unnest(v_cols) as c) || ')';
  end loop;

  if p_set is not null then
    v_set_cond := format('collection = %L', p_set);
  end if;
  if p_year is not null then
    v_year_cond := format('release_year = %s', p_year);
  end if;
  -- At most 20 edition spellings.
  v_editions := array(select distinct left(e, 100) from unnest(coalesce(p_editions, '{}')) with ordinality as t(e, n) where e is not null and n <= 20);
  if cardinality(v_editions) > 0 then
    v_edition_cond := format('edition_type = any (%L::text[])', v_editions);
  end if;

  execute format($q$
    with b as materialized (%1$s),
    sets as (
      select collection, count(*) as n from b
       where collection <> '' and %3$s and %4$s
       group by collection order by collection limit 20001
    ),
    years as (
      select release_year, count(*) as n from b
       where release_year is not null and %2$s and %4$s
       group by release_year
    ),
    editions as (
      select edition_type, count(*) as n from b
       where edition_type is not null and edition_type <> '' and %2$s and %3$s
       group by edition_type order by n desc, edition_type limit 500
    )
    select jsonb_build_object(
      'sets', coalesce((select jsonb_agg(jsonb_build_array(collection, n) order by collection)
                          from (select * from sets order by collection limit 20000) s), '[]'::jsonb),
      'sets_truncated', (select count(*) > 20000 from sets),
      'years', coalesce((select jsonb_agg(jsonb_build_array(release_year, n) order by release_year desc) from years), '[]'::jsonb),
      'editions', coalesce((select jsonb_agg(jsonb_build_array(edition_type, n) order by n desc, edition_type) from editions), '[]'::jsonb)
    )
  $q$, v_base, v_set_cond, v_year_cond, v_edition_cond)
  into v_result;

  return v_result;
end
$fn$;

revoke all on function public.catalogue_browse_facets(text[], text, integer, text[]) from public;
grant execute on function public.catalogue_browse_facets(text[], text, integer, text[]) to anon, authenticated, service_role;

drop function if exists public.catalogue_browse_search(text[]);
drop function if exists pinhunt_private.catalogue_search_sql(text[]);

commit;

notify pgrst, 'reload schema';
