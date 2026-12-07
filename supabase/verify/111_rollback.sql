-- ============================================================
-- Rollback for migration 111 → back to 110's search helper.
--
-- Never applied by an agent. Run in the SQL editor of the project where 111
-- was applied (staging first). It puts pinhunt_private.catalogue_search_sql
-- back exactly as in 110 (close spelling checked for every word of 4+
-- letters). No app update needed; no table, row, policy or index changes.
-- ============================================================

begin;

create or replace function pinhunt_private.catalogue_search_sql(
  p_tokens text[], out match_sql text, out rank_sql text
)
language plpgsql immutable
set search_path = pg_catalog, pg_temp
as $fn$
declare
  -- At most 100 characters and 8 words are used (as 107).
  q text := nullif(trim(left(array_to_string((coalesce(p_tokens, '{}'::text[]))[1:50], ' '), 100)), '');
  -- The nine fields of search_catalogue_pins (076), and the park (107).
  v_cols constant text[] := array['title', 'brand', 'collection', 'main_character', 'all_characters',
                                  'search_aliases', 'normalised_series', 'main_subject', 'release_scope',
                                  'origin'];
  -- Close spelling is checked only where it's useful and indexed (075).
  v_fuzzy_cols constant text[] := array['title', 'collection', 'normalised_series', 'main_character'];
  -- Short abbreviations kept as words of their own (not joined to the word before).
  v_short_abbr constant text[] := array['dl', 'hm', 'le', 'lr'];
  v_terms text[] := '{}';
  v_tok text;
  v_word text;
  v_alts text[];
  v_alt text;
  v_pat text;
  v_or text;
  v_title text;
  v_set text;
  v_who text;
  v_close text;
  v_count integer := 0;
begin
  match_sql := '';
  rank_sql := '0';
  if q is null then return; end if;

  -- Words, with a short word joined to the one before it as a phrase ("wave a").
  for v_tok in
    select x from unnest(regexp_split_to_array(lower(q), '[^[:alnum:]'']+')) as x where x <> ''
  loop
    if length(v_tok) <= 2 and not (v_tok = any(v_short_abbr)) then
      if cardinality(v_terms) > 0 then
        v_terms[cardinality(v_terms)] := v_terms[cardinality(v_terms)] || ' ' || v_tok;
      end if;
      continue;
    end if;
    v_terms := v_terms || v_tok;
  end loop;

  -- No word left (e.g. just "a" or "-"): match the typed words literally, as 076.
  if cardinality(v_terms) = 0 then
    for v_tok in
      -- Only the first 8 array items are read, however many are sent.
      select left(trim(w), 64) from unnest((coalesce(p_tokens, '{}'::text[]))[1:8]) with ordinality as t(w, n)
      where length(trim(w)) > 0 and n <= 8
    loop
      v_pat := '%' || replace(replace(replace(v_tok, '\', '\\'), '%', '\%'), '_', '\_') || '%';
      match_sql := match_sql || ' and (' ||
        (select string_agg(format('p.%I ilike %L', c, v_pat), ' or ') from unnest(v_cols[1:9]) as c) || ')';
    end loop;
    return;
  end if;

  -- Each word or phrase: in a field, or an abbreviation spelled out in one, or spelled close to one.
  foreach v_word in array v_terms loop
    exit when v_count >= 8;
    v_count := v_count + 1;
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
    v_or := '';
    v_title := '';
    v_set := '';
    v_who := '';
    v_close := '';
    foreach v_alt in array v_alts loop
      v_pat := '%' || replace(replace(replace(v_alt, '\', '\\'), '%', '\%'), '_', '\_') || '%';
      v_or := v_or || (select string_agg(format('p.%I ilike %L', c, v_pat), ' or ')
              from unnest(v_cols) as c) || ' or ';
      v_title := v_title || format('p.title ilike %L or ', v_pat);
      v_set := v_set || format('p.collection ilike %1$L or p.normalised_series ilike %1$L or ', v_pat);
      v_who := v_who || format('p.main_character ilike %1$L or p.all_characters ilike %1$L or p.origin ilike %1$L or ', v_pat);
    end loop;
    if length(v_word) >= 4 and v_word !~ '[[:digit:] ]' then
      v_or := v_or || (select string_agg(format('%L operator(extensions.<%%) p.%I', v_word, c), ' or ')
              from unnest(v_fuzzy_cols) as c) || ' or ';
      v_close := format(' when %L operator(extensions.<%%) p.title then 2', v_word);
    end if;
    match_sql := match_sql || ' and (' || left(v_or, length(v_or) - 4) || ')';
    rank_sql := rank_sql || ' + (case'
      || ' when ' || left(v_title, length(v_title) - 4) || ' then 4'
      || ' when ' || left(v_set, length(v_set) - 4) || ' then 3'
      || ' when ' || left(v_who, length(v_who) - 4) || ' then 2'
      || v_close || ' else 1 end)';
  end loop;

  -- The words together, in order, in the title.
  if v_count >= 2 then
    v_pat := '%' || replace(replace(replace(array_to_string(v_terms[1:v_count], ' '), '\', '\\'), '%', '\%'), '_', '\_') || '%';
    rank_sql := rank_sql || format(' + (case when p.title ilike %L then 3 else 0 end)', v_pat);
    -- ...or in the set's name: searching a set's name puts that set first.
    -- The bonus (words + 4) beats any pin that has the words only in its own
    -- title (at most 4 a word + 3), as each word scores at least 3 in the set.
    rank_sql := rank_sql || format(
      ' + (case when p.collection ilike %1$L or p.normalised_series ilike %1$L then %2$s else 0 end)',
      v_pat, v_count + 4);
  end if;
end
$fn$;

revoke all on function pinhunt_private.catalogue_search_sql(text[]) from public, anon, authenticated;

commit;

notify pgrst, 'reload schema';
