-- PRODUCTION COPY of supabase/migrations/095_market_listing_tracking.sql
-- Hand-made (095 has no staging guard for build-production-migrations.mjs to
-- swap): the production guard below, then 095 byte-for-byte (it runs in its own transaction; the guard runs first and stops the editor before it starts).
-- If the guard stops, nothing is changed.
-- Apply in the PRODUCTION SQL editor, by the maintainer only. The pricing code reads its market_listings columns (checked 4 Dec 2026: missing in production).
-- Then run: notify pgrst, 'reload schema';
-- Check the body matches 095: the file minus these header lines and the guard
-- block contains supabase/migrations/095_market_listing_tracking.sql unchanged.

do $$
begin
  -- PRODUCTION guard (same checks as build-production-migrations.mjs uses).
  if exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'This is the staging project (it has the pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
  if to_regprocedure('public.pinhunt_environment()') is null then
    raise exception 'Project marker pinhunt_environment() is missing (073_RUNBOOK.md). Nothing was changed.';
  end if;
  if (select public.pinhunt_environment()) is distinct from 'production' then
    raise exception 'This project is not production (pinhunt_environment()). Nothing was changed.';
  end if;
  if to_regclass('public.market_listings') is null then
    raise exception 'market_listings (049) is missing. Nothing was changed.';
  end if;
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'market_listings' and column_name = 'buying_options') then
    raise exception 'market_listings.buying_options already exists here: 095 is already applied. Nothing was changed.';
  end if;
end $$;

-- ============================================================
-- Migration 095: eBay buying options and live-listing tracking on market
-- listing evidence (PRICE-01, #832; pricing design §5, §6)
--
-- DRAFT, L3. Never applied by an agent. Staging first: apply in the Supabase
-- SQL editor, run supabase/verify/095_verify.sql there, then:
--   notify pgrst, 'reload schema';
-- Production is a separate, later approval (after the eBay API licence
-- review, LAUNCH-BLOCKERS L2).
--
-- Must be applied BEFORE the API server code of #832 runs a market refresh
-- or revalue against this database: that code writes and reads
-- market_listings.buying_options.
--
-- Purely additive: six nullable or defaulted columns (with CHECKs), one
-- self-referencing foreign key and two partial indexes on market_listings.
-- No existing column, constraint, policy, grant, trigger or row is changed or
-- removed. Existing rows get NULL / 0 in every new column.
--
--   buying_options   eBay Browse `buyingOptions` of an ACTIVE row, e.g.
--                    {FIXED_PRICE,BEST_OFFER}. NULL = not reported (every row
--                    stored before 095). Valuation v2.2 counts a listing
--                    with BEST_OFFER 15% below its asking price (#820).
--   ebay_item_id     (generated) the plain eBay item number of an eBay row:
--                    "v1|<n>|0" (Browse) or "<n>" (Soldgraph) → "<n>". Same
--                    rule as seller_items.ebay_item_id (093), so a live
--                    listing and its later sale join on it.
--   end_state        live-listing tracking (design §5): 'active' while seen,
--                    'sold' once matched to a sold row, 'ended_unknown' when it
--                    disappeared and no sale was found. NULL = not tracked.
--   ended_at         when the listing was first seen gone.
--   sold_listing_id  the market_listings row of its sale, once matched
--                    (active rows only). ON DELETE SET NULL.
--   end_checks       how many sold searches have looked for it (0–10).
--
-- No seller names, images or location text: market_listings stays free of
-- personal data (049, 054). market_listings stays service role only (049):
-- no grant or policy for anon or authenticated is added. Run AFTER 049 and
-- 054 (055 recommended). Safe to run more than once. Rollback at the bottom.
-- ============================================================

begin;

alter table market_listings
  add column if not exists buying_options text[]
    check (
      buying_options is null
      or (
        cardinality(buying_options) <= 6
        and (cardinality(buying_options) = 0
             or array_to_string(buying_options, ',') ~ '^[A-Z_]{2,30}(,[A-Z_]{2,30}){0,5}$')
      )
    ),
  add column if not exists ebay_item_id text generated always as (
    case
      when source_id not like 'ebay_browse:%' and source_id not like 'soldgraph:ebay_%' then null
      when external_id ~ '^v1\|[0-9]+\|' then split_part(external_id, '|', 2)
      when external_id ~ '^[0-9]+$' then external_id
    end
  ) stored,
  add column if not exists end_state text
    check (end_state is null or end_state in ('active', 'sold', 'ended_unknown')),
  add column if not exists ended_at timestamptz,
  add column if not exists sold_listing_id uuid references market_listings(id) on delete set null,
  add column if not exists end_checks smallint not null default 0
    check (end_checks between 0 and 10);

-- Tracking fields belong to active rows only; buying options too.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'market_listing_tracking_active_only') then
    alter table market_listings add constraint market_listing_tracking_active_only check (
      price_kind = 'active'
      or (buying_options is null and end_state is null and ended_at is null and sold_listing_id is null and end_checks = 0)
    );
  end if;
end $$;

create index if not exists market_listings_ebay_item_id_idx
  on market_listings (ebay_item_id) where ebay_item_id is not null;
create index if not exists market_listings_end_state_idx
  on market_listings (end_state, ended_at) where end_state is not null;

comment on column market_listings.buying_options is
  'eBay Browse buyingOptions of an active row (e.g. {FIXED_PRICE,BEST_OFFER}); NULL = not reported. 095, #832.';
comment on column market_listings.ebay_item_id is
  'Generated: plain eBay item number of an eBay row, the join key between a live listing and its sale. 095.';
comment on column market_listings.end_state is
  'Live-listing tracking: active | sold | ended_unknown; NULL = not tracked. 095, pricing design §5.';
comment on column market_listings.ended_at is
  'When a tracked live listing was first seen gone. 095.';
comment on column market_listings.sold_listing_id is
  'The market_listings row of this live listing''s sale, once matched by eBay item number. 095.';
comment on column market_listings.end_checks is
  'Sold searches run for this gone live listing (at most 10). 095.';

commit;

-- ── Rollback (safe: nothing else references these) ──────────────────────────
-- begin;
--   drop index if exists market_listings_end_state_idx;
--   drop index if exists market_listings_ebay_item_id_idx;
--   alter table market_listings drop constraint if exists market_listing_tracking_active_only;
--   alter table market_listings
--     drop column if exists end_checks,
--     drop column if exists sold_listing_id,
--     drop column if exists ended_at,
--     drop column if exists end_state,
--     drop column if exists ebay_item_id,
--     drop column if exists buying_options;
-- commit;
-- notify pgrst, 'reload schema';
