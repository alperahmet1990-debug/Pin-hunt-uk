-- ============================================================
-- Rollback for migration 090 (narrowed search_path) → back to 089 / 077.
--
-- Never applied by an agent. Run in the SQL editor of the project where 090
-- was applied (staging first). Restores catalogue_coverage_page exactly as in
-- 089 and catalogue_coverage_summary / catalogue_coverage_set_totals exactly
-- as in 077, with their grants, in one transaction. Exactness is checked by
-- scripts/catalogue-gap/production-import.test.mjs. This puts back the wider
-- search_path, so use it only while the cause of a problem is fixed.
-- ============================================================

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
set search_path = public, pinhunt_private, extensions, pg_temp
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

create or replace function public.catalogue_coverage_summary(
  p_year integer default null,
  p_origin text default null,
  p_character text default null,
  p_set text default null,
  p_owned text[] default null,
  p_facet text default null
)
returns jsonb
language plpgsql stable security definer
set search_path = public, pinhunt_private, extensions, pg_temp
as $fn$
declare
  v_stats jsonb;
  v_facet jsonb := null;
  v_where text;
begin
  if not pinhunt_private.coverage_allowed() then return null; end if;

  execute
    'select jsonb_build_object('
    ' ''total'', count(*),'
    ' ''withPhoto'', count(*) filter (where v.image_source is not null),'
    ' ''community'', count(*) filter (where v.image_source = ''community''),'
    ' ''reference'', count(*) filter (where v.image_source = ''reference''),'
    ' ''needs'', count(*) filter (where v.image_source is null and v.pending_count = 0 and v.my_status is distinct from ''pending''),'
    ' ''pending'', count(*) filter (where v.pending_count > 0 or v.my_status = ''pending''),'
    ' ''mine'', count(*) filter (where v.pinhunt_id = any($1)),'
    ' ''info'', count(*) filter (where cardinality(v.missing_fields) > 0),'
    ' ''back'', count(*) filter (where v.needs_back_image))'
    ' from pinhunt_private.catalogue_coverage v where '
    || pinhunt_private.coverage_where(null, null, 'all', p_year, p_origin, p_character, p_set)
    into v_stats using coalesce(p_owned, '{}'::text[]);

  if p_facet in ('year', 'origin', 'character', 'set') then
    v_where := pinhunt_private.coverage_where(null, null, 'all',
      case when p_facet = 'year' then null else p_year end,
      case when p_facet = 'origin' then null else p_origin end,
      case when p_facet = 'character' then null else p_character end,
      case when p_facet = 'set' then null else p_set end);
    execute format(
      'select coalesce(jsonb_agg(jsonb_build_object(''value'', value, ''count'', n) order by %s), ''[]''::jsonb)'
      ' from (select value, count(*) as n from (select %s as value from pinhunt_private.catalogue_coverage v where %s) x'
      ' where value is not null and value <> '''' group by value) y',
      case when p_facet = 'year' then 'value::int desc' else 'value' end,
      case p_facet
        when 'year' then 'v.release_year::text'
        when 'origin' then 'trim(v.origin)'
        when 'set' then 'v.set_name'
        else 'unnest(array(select distinct trim(c) from unnest(string_to_array(coalesce(v.all_characters, '''') || '','' || coalesce(v.main_character, ''''), '','')) c))'
      end,
      v_where)
      into v_facet;
  end if;

  return jsonb_build_object('stats', v_stats, 'facet', v_facet);
end
$fn$;

create or replace function public.catalogue_coverage_set_totals(p_sets text[])
returns table (set_name text, total integer, with_photo integer)
language plpgsql stable security definer
set search_path = public, pinhunt_private, extensions, pg_temp
as $fn$
begin
  if not pinhunt_private.coverage_allowed() or p_sets is null then return; end if;
  return query execute format(
    'select v.set_name, count(*)::int, (count(*) filter (where v.image_source is not null))::int'
    ' from pinhunt_private.catalogue_coverage v where v.set_name = any(%L::text[]) group by v.set_name', p_sets);
end
$fn$;

revoke all on function public.catalogue_coverage_page(text[], text, text, integer, text, text, text, integer, integer, text) from public;
revoke all on function public.catalogue_coverage_page(text[], text, text, integer, text, text, text, integer, integer, text) from anon;
grant execute on function public.catalogue_coverage_page(text[], text, text, integer, text, text, text, integer, integer, text) to authenticated, service_role;
revoke all on function public.catalogue_coverage_summary(integer, text, text, text, text[], text) from public;
grant execute on function public.catalogue_coverage_summary(integer, text, text, text, text[], text) to authenticated, service_role;
revoke all on function public.catalogue_coverage_set_totals(text[]) from public;
grant execute on function public.catalogue_coverage_set_totals(text[]) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
