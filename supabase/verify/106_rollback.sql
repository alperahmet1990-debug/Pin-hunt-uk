-- ============================================================
-- Rollback for migration 106 (forgiving Contribute pictures search) → back to 077.
--
-- Never applied by an agent. Run in the SQL editor of the project where 106
-- was applied (staging first). Restores pinhunt_private.coverage_where exactly
-- as in 077, with its grants: the search goes back to exact words only.
-- No app update needed either way.
-- ============================================================

begin;

-- ── Shared WHERE clause, built with literals so each call gets its own plan ──
create or replace function pinhunt_private.coverage_where(
  p_ids text[], p_query text, p_filter text,
  p_year integer, p_origin text, p_character text, p_set text
) returns text
language plpgsql immutable
set search_path = public, pg_temp
as $fn$
declare
  w text := 'true';
  q text := nullif(trim(coalesce(p_query, '')), '');
begin
  if p_ids is not null then w := w || format(' and v.pinhunt_id = any(%L::text[])', p_ids); end if;
  if p_year is not null then w := w || format(' and v.release_year = %L', p_year); end if;
  if p_origin is not null then w := w || format(' and v.origin = %L', p_origin); end if;
  if p_set is not null then w := w || format(' and v.set_name = %L', p_set); end if;
  if p_character is not null then
    w := w || format(
      ' and (v.main_character = %1$L or %1$L = any(array(select trim(x) from unnest(string_to_array(v.all_characters, %2$L)) x)))',
      p_character, ',');
  end if;
  if q is not null then
    -- A PHUK id, or the same word search as the catalogue (search_catalogue_pins, 076).
    w := w || format(
      ' and (v.pinhunt_id ilike %L or v.pin_uuid in (select s.id from public.search_catalogue_pins(%L::text[]) s))',
      replace(replace(q, '%', '\%'), '_', '\_') || '%',
      regexp_split_to_array(trim(regexp_replace(q, '[,().]', ' ', 'g')), '\s+'));
  end if;
  w := w || case coalesce(p_filter, 'all')
    when 'needs'     then ' and v.image_source is null and v.pending_count = 0 and v.my_status is distinct from ''pending'''
    when 'reference' then ' and v.image_source = ''reference'''
    when 'community' then ' and v.image_source = ''community'''
    when 'pending'   then ' and (v.pending_count > 0 or v.my_status = ''pending'')'
    when 'info'      then ' and cardinality(v.missing_fields) > 0'
    when 'back'      then ' and v.needs_back_image'
    else ''
  end;
  return w;
end
$fn$;

revoke all on function pinhunt_private.coverage_where(text[], text, text, integer, text, text, text) from public, anon, authenticated;

commit;
