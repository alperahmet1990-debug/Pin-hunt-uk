-- ============================================================
-- Migration 098: switch on eBay live listings as a price source (#856)
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor first,
-- then the production copy (supabase/verify/production-rollout/
-- 098_ebay_live_sources.PRODUCTION.sql). Run AFTER 049 and 055.
-- Rollback: supabase/verify/098_rollback.sql.
--
-- Why: Soldgraph finds no recent eBay sales for many older pins, but eBay
-- often has them listed for sale. scripts/market-refresh.mjs can now search
-- eBay live listings (Browse API, free) and store them as "active" evidence;
-- valuations from listings only are labelled as asking prices (basis
-- "listings"), never mixed into sold-price figures.
--
-- What: data only, no schema change.
--   - ebay_browse:ebay_gb_active (seeded disabled in 049) is enabled.
--   - ebay_browse:ebay_us_active is added, enabled. Same 30-day row retention
--     as the UK source (049 default).
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
end $$;

begin;

insert into market_sources (id, provider, marketplace, market, currency, evidence_type, enabled, retention_days) values
  ('ebay_browse:ebay_gb_active', 'ebay_browse', 'ebay', 'UK', 'GBP', 'active', true, 30),
  ('ebay_browse:ebay_us_active', 'ebay_browse', 'ebay', 'US', 'USD', 'active', true, 30)
on conflict (id) do update set enabled = true, updated_at = now();

commit;

-- ── Verification ──────────────────────────────────────────────────────────────
--   select id, enabled, market, currency, evidence_type, retention_days
--     from market_sources where provider = 'ebay_browse' order by id;
--   -- ebay_browse:ebay_gb_active | true | UK | GBP | active | 30
--   -- ebay_browse:ebay_us_active | true | US | USD | active | 30
