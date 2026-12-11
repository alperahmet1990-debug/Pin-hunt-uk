-- ============================================================
-- Migration 120: per-copy inventory, readers step (#1097, rollout step 2)
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor after
-- 119, then the production copy under separate approval.
-- Design: docs/design/per-copy-inventory.md ("Readers to switch"), PR #1129.
--
-- Why: after 119, status/quantity are derived from the split columns, so
-- every existing reader keeps returning the same results. The one meaning
-- that changes is ISO: a collector can now own a pin AND have it on their
-- ISO (Owned + ISO, e.g. hunting an upgrade). Such a row derives status
-- 'owned', so readers that test status = 'wanted' would miss that ISO.
--
-- What (no signature, return type or grant changes; CREATE OR REPLACE keeps
-- existing grants):
--   1. get_potential_trades (007): wanted -> iso; for_trade -> for_trade_qty > 0.
--   2. get_collectors_nearby (020): the same in viewer_wanted,
--      viewer_for_trade, match_counts, for_trade_count and wanted_count.
--      Counts stay unique pins.
--   3. get_shared_list (104): the ISO list uses iso; the trade list uses
--      for_trade_qty > 0. Only redefined if the function exists (103/104 are
--      not yet applied everywhere). If 103/104 are applied AFTER this file,
--      re-run this file afterwards, because 104 would restore the old test.
--
-- Unchanged on purpose (equivalent while status is derived by 119's
-- trigger, which stays until contract, design step 5; switch them then):
--   status in ('owned','for_trade')  ==  total_owned_qty > 0
--       032 chat pin validation, 065 community prices (two places),
--       070 trade_write_items
--   status = 'for_trade'             ==  for_trade_qty > 0
--       032 For Trade badge check, 117 For Trade read functions
--   059 account deletion and 076/084 catalogue visibility don't test status.
--
-- Behaviour with no Owned + ISO rows: identical results (checked by
-- supabase/verify/120_verify.mjs). With Owned + ISO rows: such a pin now
-- counts as ISO for matching, Collectors Nearby and the shared ISO list.
--
-- ROLLBACK: re-run the function definitions from 007 (get_potential_trades),
-- 020 (get_collectors_nearby) and 104 (get_shared_list), then
--   notify pgrst, 'reload schema';
--
-- VERIFY: node supabase/verify/120_verify.mjs (throwaway Postgres), and on
-- staging: supabase/verify/120_verify.sql.
--
-- STAGING RUN: the guard stops unless this is the staging project.
-- Safe to re-run.
-- ============================================================

begin;

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'user_pins' and column_name = 'iso')
     or to_regprocedure('public.set_user_pin_holding(text, integer, integer, boolean, text)') is null then
    raise exception 'Migration 119 is not applied (user_pins.iso / set_user_pin_holding missing). Nothing was changed.';
  end if;
  if to_regprocedure('public.get_potential_trades(uuid, uuid)') is null
     or to_regprocedure('public.get_collectors_nearby(uuid, integer)') is null then
    raise exception 'Migrations 007/020 are not applied. Nothing was changed.';
  end if;
end $$;

-- ── 1. Trade matching with one collector ─────────────────────────────────────

CREATE OR REPLACE FUNCTION public.get_potential_trades(
  p_viewer_id    uuid,
  p_collector_id uuid
)
RETURNS TABLE (
  direction  text,
  pin_id     uuid,
  pinhunt_id text,
  title      text,
  image_url  text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_collector_public boolean;
BEGIN
  -- Security check 1: caller must be the authenticated viewer.
  IF auth.uid() IS DISTINCT FROM p_viewer_id THEN
    RETURN;
  END IF;

  -- Security check 2: target collector must have a public profile with a username
  -- set. This mirrors the existing RLS design for public profile data and prevents
  -- any authenticated user from probing arbitrary user IDs to infer their
  -- wanted/for-trade pin inventory.
  SELECT EXISTS (
    SELECT 1
    FROM profiles
    WHERE id                 = p_collector_id
      AND profile_visibility = 'public'
      AND username           IS NOT NULL
  ) INTO v_collector_public;

  IF NOT v_collector_public THEN
    RETURN;
  END IF;

  RETURN QUERY

  -- Pins the collector has for trade that the viewer wants
  SELECT
    'they_have_i_want'::text,
    p.id   AS pin_id,
    p.pinhunt_id::text,
    p.title::text,
    p.image_url::text
  FROM user_pins up_c
  JOIN user_pins up_v ON up_v.pin_id   = up_c.pin_id
                      AND up_v.user_id  = p_viewer_id
                      AND up_v.iso
  JOIN pins p ON p.id = up_c.pin_id
  WHERE up_c.user_id = p_collector_id
    AND up_c.for_trade_qty > 0

  UNION ALL

  -- Pins the viewer has for trade that the collector wants
  SELECT
    'i_have_they_want'::text,
    p.id   AS pin_id,
    p.pinhunt_id::text,
    p.title::text,
    p.image_url::text
  FROM user_pins up_v
  JOIN user_pins up_c ON up_c.pin_id   = up_v.pin_id
                      AND up_c.user_id  = p_collector_id
                      AND up_c.iso
  JOIN pins p ON p.id = up_v.pin_id
  WHERE up_v.user_id = p_viewer_id
    AND up_v.for_trade_qty > 0;
END;
$$;

-- ── 2. Collectors Nearby ─────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.get_collectors_nearby(
  p_viewer_id    uuid,
  p_radius_miles integer DEFAULT 25
)
RETURNS TABLE (
  id                    uuid,
  username              text,
  avatar_url            text,
  bio                   text,
  town                  text,
  county                text,
  distance_band         text,
  distance_sort_key     integer,
  open_to_local_trades  boolean,
  open_to_postal_trades boolean,
  happy_to_travel       boolean,
  for_trade_count       bigint,
  wanted_count          bigint,
  pins_they_have_i_want bigint,
  pins_i_have_they_want bigint,
  match_score           float8,
  last_active_at        timestamptz,
  positive_ratings      bigint,
  total_ratings         bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lat float8;
  v_lng float8;
BEGIN
  -- Security: caller must be the authenticated user
  IF auth.uid() IS DISTINCT FROM p_viewer_id THEN
    RETURN;
  END IF;

  -- Read viewer's coordinates (never returned to client)
  SELECT approx_lat, approx_lng
    INTO v_lat, v_lng
    FROM profiles
   WHERE profiles.id = p_viewer_id;

  -- If viewer has no location, return nothing
  IF v_lat IS NULL OR v_lng IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH
    -- Bounding-box pre-filter (uses geo index), then exact Haversine
    candidates AS (
      SELECT
        p.id,
        haversine_miles(v_lat, v_lng, p.approx_lat, p.approx_lng) AS dist_miles
      FROM profiles p
      WHERE p.nearby_discovery_enabled = true
        AND p.profile_visibility = 'public'
        AND p.allow_messages = true
        AND p.username IS NOT NULL
        AND p.id <> p_viewer_id
        AND p.approx_lat IS NOT NULL
        AND p.approx_lng IS NOT NULL
        -- Rough bounding box: 1° lat ≈ 69 miles, 1° lng ≈ 69·cos(lat) miles
        AND p.approx_lat BETWEEN v_lat - (p_radius_miles::float8 / 69.0)
                              AND v_lat + (p_radius_miles::float8 / 69.0)
        AND p.approx_lng BETWEEN v_lng - (p_radius_miles::float8 / (69.0 * cos(radians(v_lat))))
                              AND v_lng + (p_radius_miles::float8 / (69.0 * cos(radians(v_lat))))
    ),
    within_radius AS (
      SELECT c.id, c.dist_miles
        FROM candidates c
       WHERE c.dist_miles <= p_radius_miles
    ),
    -- Viewer's wanted pins
    viewer_wanted AS (
      SELECT pin_id FROM user_pins
       WHERE user_id = p_viewer_id AND iso
    ),
    -- Viewer's for-trade pins
    viewer_for_trade AS (
      SELECT pin_id FROM user_pins
       WHERE user_id = p_viewer_id AND for_trade_qty > 0
    ),
    -- Per-collector match counts
    match_counts AS (
      SELECT
        wr.id,
        COUNT(DISTINCT up.pin_id) FILTER (
          WHERE up.for_trade_qty > 0
            AND up.pin_id IN (SELECT pin_id FROM viewer_wanted)
        ) AS they_have_i_want,
        COUNT(DISTINCT up.pin_id) FILTER (
          WHERE up.iso
            AND up.pin_id IN (SELECT pin_id FROM viewer_for_trade)
        ) AS i_have_they_want
      FROM within_radius wr
      LEFT JOIN user_pins up ON up.user_id = wr.id
        AND (up.for_trade_qty > 0 OR up.iso)
      GROUP BY wr.id
    ),
    -- Trade ratings per collector
    ratings AS (
      SELECT
        ratee_id,
        COUNT(*) FILTER (WHERE is_positive) AS pos,
        COUNT(*)                             AS total
      FROM trade_ratings
      WHERE ratee_id IN (SELECT wr2.id FROM within_radius wr2)
      GROUP BY ratee_id
    )
  SELECT
    p.id,
    p.username::text,
    p.avatar_url::text,
    p.bio::text,
    p.town::text,
    p.county::text,
    distance_band_label(wr.dist_miles)::text      AS distance_band,
    distance_band_sort_key(wr.dist_miles)::integer AS distance_sort_key,
    p.open_to_local_trades,
    p.open_to_postal_trades,
    p.happy_to_travel,
    (SELECT COUNT(*) FROM user_pins up WHERE up.user_id = p.id AND up.for_trade_qty > 0) AS for_trade_count,
    (SELECT COUNT(*) FROM user_pins up WHERE up.user_id = p.id AND up.iso)                AS wanted_count,
    COALESCE(mc.they_have_i_want, 0) AS pins_they_have_i_want,
    COALESCE(mc.i_have_they_want, 0) AS pins_i_have_they_want,
    (
      -- Two-way bonus (highest weight)
      CASE WHEN COALESCE(mc.they_have_i_want, 0) > 0
                AND COALESCE(mc.i_have_they_want, 0) > 0 THEN 3 ELSE 0 END
      -- They have pins I want
      + COALESCE(mc.they_have_i_want, 0) * 2
      -- I have pins they want
      + COALESCE(mc.i_have_they_want, 0)
      -- Recency boost: active in last 7 days
      + CASE WHEN p.updated_at > NOW() - INTERVAL '7 days' THEN 1 ELSE 0 END
      -- Inactivity penalty: inactive 30+ days
      - CASE WHEN p.updated_at < NOW() - INTERVAL '30 days' THEN 2 ELSE 0 END
      -- Distance boost: closer band = slightly higher score
      + CASE distance_band_sort_key(wr.dist_miles)
          WHEN 1 THEN 1
          WHEN 2 THEN 0
          ELSE -0
        END
    )::float8                          AS match_score,
    p.updated_at                       AS last_active_at,
    COALESCE(r.pos, 0)                 AS positive_ratings,
    COALESCE(r.total, 0)               AS total_ratings
  FROM profiles p
  JOIN within_radius wr ON wr.id = p.id
  LEFT JOIN match_counts mc ON mc.id = p.id
  LEFT JOIN ratings r ON r.ratee_id = p.id;
END;
$$;

-- ── 3. Shared ISO / For Trade list (only where 103/104 are applied) ──────────

do $outer$
begin
  if to_regprocedure('public.get_shared_list(text, text)') is null then
    raise notice 'get_shared_list not present (103/104 not applied): skipped. Re-run 120 after applying them.';
    return;
  end if;
  execute $sl$
create or replace function public.get_shared_list(p_username text, p_list text)
returns table (
  username    text,
  avatar_url  text,
  pinhunt_id  text,
  title       text,
  set_name    text,
  image_url   text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with owner as (
    select p.id, p.username
    from public.profiles p
    where p_list in ('iso', 'trade')
      and p_username is not null
      and char_length(p_username) between 1 and 40
      and p.username is not null
      and lower(p.username) = lower(p_username)
      and case p_list when 'iso' then p.share_iso_list else p.share_trade_list end
      and p.age_declined_at is null
      and p.profile_visibility = 'public'
      and not exists (select 1 from public.user_suspensions s where s.user_id = p.id)
    limit 1
  )
  -- A left join so an opted-in list with no pins still returns one row
  -- (pin columns null): the page then says "nothing here yet" instead of 404.
  select o.username, null::text, l.pinhunt_id, l.title, l.collection, l.image_url
  from owner o
  left join lateral (
    select pin.pinhunt_id, pin.title, pin.collection, pin.image_url
    from public.user_pins up
    join public.pins pin
      on pin.id = up.pin_id
     and pin.verification_status = 'verified'
     and pin.is_searchable = true
    where up.user_id = o.id
      and case p_list when 'iso' then up.iso else up.for_trade_qty > 0 end
    order by pin.collection, pin.title, pin.pinhunt_id
    limit 200
  ) l on true
  order by l.collection, l.title, l.pinhunt_id;
$$;
  $sl$;
end
$outer$;

commit;

notify pgrst, 'reload schema';
