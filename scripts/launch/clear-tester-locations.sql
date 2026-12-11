-- ============================================================
-- Clear testers' postcodes and coordinates before launch (#1163, launch
-- legal review item B6).
--
-- Collectors Nearby is hidden for V1, so the postcodes and approximate
-- coordinates stored by earlier testers are not needed. This clears, on
-- every profile:
--   profiles.postcode, profiles.approx_lat, profiles.approx_lng
-- (has_location_set follows approx_lat through its trigger, 008).
-- Town, county and country are shown on profiles and are NOT touched.
--
-- Run in the Supabase SQL editor, STAGING FIRST:
--   1. Open the staging project's SQL editor. Leave `target` as 'staging'.
--   2. Run the whole file. The result shows the counts before and after;
--      every "after" count for postcode and coordinates should be 0, and the
--      town, county and country counts unchanged.
--   3. Running it again is safe: it changes nothing and shows 0s.
-- Production: only with the maintainer's approval. Change `target` below to
-- 'production' and run it in the production project's SQL editor.
--
-- The guard stops everything (nothing is changed) unless the project is the
-- one named in `target`: the staging marker bucket must exist for 'staging'
-- and must not for 'production', and pinhunt_environment() (073), where it
-- exists, must agree.
--
-- Not reversible: the old values are not kept anywhere. Take a backup first
-- if they might be needed.
-- ============================================================

begin;

do $$
declare
  target text := 'staging';  -- <- 'staging' or 'production'
  is_staging boolean := exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker');
  actual text;
begin
  if target not in ('staging', 'production') then
    raise exception 'Project guard: target must be staging or production. Nothing was changed.';
  end if;
  if (target = 'staging') is distinct from is_staging then
    raise exception 'Project guard: this is not the % project. Nothing was changed.', target;
  end if;
  if to_regprocedure('public.pinhunt_environment()') is not null then
    execute 'select public.pinhunt_environment()' into actual;
    if actual is distinct from target then
      raise exception 'Project guard: this is %, not %. Nothing was changed.', actual, target;
    end if;
  elsif target = 'production' then
    raise exception 'Project guard: pinhunt_environment() is missing, so production cannot be confirmed. Nothing was changed.';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public'
                  and table_name = 'profiles' and column_name = 'postcode')
     or not exists (select 1 from information_schema.columns where table_schema = 'public'
                  and table_name = 'profiles' and column_name = 'approx_lat') then
    raise exception 'Project guard: migrations 007 and 012 are not applied. Nothing was changed.';
  end if;
end $$;

create temp table clear_tester_locations_counts (step text, postcode int, coordinates int, town int, county int, country int)
  on commit drop;

insert into clear_tester_locations_counts
select '1 before', count(postcode), count(*) filter (where approx_lat is not null or approx_lng is not null),
       count(town), count(county), count(country)
  from public.profiles;

update public.profiles
   set postcode = null, approx_lat = null, approx_lng = null
 where postcode is not null or approx_lat is not null or approx_lng is not null;

insert into clear_tester_locations_counts
select '2 after', count(postcode), count(*) filter (where approx_lat is not null or approx_lng is not null),
       count(town), count(county), count(country)
  from public.profiles;

select * from clear_tester_locations_counts order by step;

commit;
