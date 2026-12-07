-- ============================================================
-- Rollback for migration 107 → back to 106's Contribute pictures search.
--
-- Never applied by an agent. Run in the SQL editor of the project where 107
-- was applied (staging first). Restores pinhunt_private.coverage_where exactly
-- as in 106, with its grants. The park index (pins_origin_trgm_idx) is left in
-- place: it is harmless; drop it with
--   drop index if exists public.pins_origin_trgm_idx;
-- No app update needed either way. (To go back to 077, run 106_rollback.sql.)
-- ============================================================

begin;

create or replace function pinhunt_private.coverage_where(
  p_ids text[], p_query text, p_filter text,
  p_year integer, p_origin text, p_character text, p_set text
) returns text
language plpgsql immutable
set search_path = public, pg_temp
as $fn$
declare
  w text := 'true';
  -- At most 100 characters and 8 words are used (bounds the WHERE text and the work per search).
  q text := nullif(trim(left(coalesce(p_query, ''), 100)), '');
  -- Same nine fields as search_catalogue_pins (076).
  v_cols constant text[] := array['title', 'brand', 'collection', 'main_character', 'all_characters',
                                  'search_aliases', 'normalised_series', 'main_subject', 'release_scope'];
  -- Close spelling is checked only where it's useful and indexed (075).
  v_fuzzy_cols constant text[] := array['title', 'collection', 'normalised_series', 'main_character'];
  v_words text := '';
  v_word text;
  v_alts text[];
  v_alt text;
  v_or text;
  v_count integer := 0;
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
    -- Each word: in a field, or an abbreviation spelled out in one, or spelled close to one.
    for v_word in
      select x from unnest(regexp_split_to_array(lower(q), '[^[:alnum:]'']+')) as x where x <> ''
    loop
      exit when v_count >= 8;
      v_alts := case when length(v_word) >= 3 then array[v_word] else array[]::text[] end || case v_word
        when 'wdw'  then array['walt disney world']
        when 'dlp'  then array['disneyland paris', 'disneyland resort paris']
        when 'dlrp' then array['disneyland resort paris', 'disneyland paris']
        when 'dlr'  then array['disneyland resort']
        when 'dl'   then array['disneyland']
        when 'dca'  then array['california adventure']
        when 'hkdl' then array['hong kong disneyland']
        when 'tdr'  then array['tokyo disney']
        when 'hm'   then array['hidden mickey']
        when 'le'   then array['limited edition']
        when 'lr'   then array['limited release']
        else array[]::text[]
      end;
      -- A 1–2 character word (not an abbreviation) is skipped: it matches nearly
      -- every pin and can't use the trigram indexes.
      continue when cardinality(v_alts) = 0;
      v_count := v_count + 1;
      v_or := '';
      foreach v_alt in array v_alts loop
        v_or := v_or || (select string_agg(format('p.%I ilike %L', c,
                  '%' || replace(replace(replace(v_alt, '\', '\\'), '%', '\%'), '_', '\_') || '%'), ' or ')
                from unnest(v_cols) as c) || ' or ';
      end loop;
      if length(v_word) >= 4 then
        v_or := v_or || (select string_agg(format('%L operator(extensions.<%%) p.%I', v_word, c), ' or ')
                from unnest(v_fuzzy_cols) as c) || ' or ';
      end if;
      v_words := v_words || ' and (' || left(v_or, length(v_or) - 4) || ')';
    end loop;

    -- A PHUK id prefix, or every word (only the prefix when no word is left).
    if v_words = '' then
      w := w || format(' and v.pinhunt_id ilike %L',
        replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%');
    else
      w := w || format(
        ' and (v.pinhunt_id ilike %L or v.pin_uuid in (select p.id from public.pins p where true%s))',
        replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%',
        v_words);
    end if;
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
