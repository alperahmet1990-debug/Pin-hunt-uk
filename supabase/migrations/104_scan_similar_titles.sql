-- ============================================================
-- Migration 104: spelling-tolerant title search for the pin scan (#944)
--
-- Why: catalogue search matches words exactly (`ilike '%word%'`), so a pin
-- titled "Malificent" never turns up for "Maleficent". When its character
-- fields are empty too, the scan can't find it at all.
--
-- What: search_pins_similar_title(term, limit) returns the verified, searchable,
-- active pins whose title contains a word close to `term` (pg_trgm word
-- similarity at the default 0.6 or more; "Malificent" scores ~0.73 against
-- "Maleficent"), closest first. The threshold can't be set per function on
-- Supabase ("permission denied to set parameter"), so the default is used.
-- It runs as the owner, like search_catalogue_pins (076), so the trigram index
-- on title (075) is used; under RLS it would scan every row. It returns only
-- what every collector can already see (verified and searchable), so running
-- as the owner reveals nothing new.
--
-- Purely additive: one function and its grants. No table, row or policy
-- changes. Safe to re-run (create or replace). Needs 075 (pg_trgm, title index).
-- The API works without it: the scan skips this search until it exists.
--
-- STAGING RUN: the guard stops unless this is the staging project.
-- PRODUCTION RUN (later): swap the guard per artifacts/api-server/scripts/PINANDPOP.md.
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
end $$;

-- p_term:  one name or word, 4 to 60 characters (anything else returns nothing).
-- p_limit: 1 to 50 rows.
create or replace function public.search_pins_similar_title(
  p_term  text,
  p_limit integer default 20
)
returns setof public.pins
language sql
stable
security definer
set search_path = public, extensions, pg_temp
as $fn$
  select p.*
    from public.pins p
   where length(trim(coalesce(p_term, ''))) between 4 and 60
     and trim(p_term) <% p.title
     and p.verification_status = 'verified'
     and p.is_searchable = true
     and p.status = 'active'
     and p.archived_at is null
     and (p.catalogue_status is null or p.catalogue_status <> 'archived')
   order by word_similarity(trim(p_term), p.title) desc, p.title, p.id
   limit greatest(1, least(coalesce(p_limit, 20), 50));
$fn$;

revoke all on function public.search_pins_similar_title(text, integer) from public;
grant execute on function public.search_pins_similar_title(text, integer) to anon, authenticated, service_role;

notify pgrst, 'reload schema';

-- ── Verification (staging; run each line on its own) ──────────────────────────
--   select pinhunt_id, title from search_pins_similar_title('Maleficent', 20);   -- includes any "Malificent" titles
--   select count(*) from search_pins_similar_title('zzzzqx', 20);                -- 0
--   select count(*) from search_pins_similar_title('abc', 20);                   -- 0 (too short)
--   explain select * from search_pins_similar_title('Maleficent', 20);          -- fast; in the body, a Bitmap Index Scan on pins_title_trgm_idx
-- ============================================================
-- End of migration 104.
-- ============================================================
