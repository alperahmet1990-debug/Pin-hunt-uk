-- Rollback for 098_ebay_live_sources.sql: switch both eBay live sources off.
-- Run in the project being rolled back (staging first); the notice below says
-- which one this is. The US row is kept (market_listings rows may reference
-- it); valuations ignore disabled sources (loadStoredEvidence).
do $$
begin
  raise notice 'Rolling back 098 in: %', case
    when exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then 'STAGING'
    when to_regprocedure('public.pinhunt_environment()') is not null then (select public.pinhunt_environment())
    else 'UNKNOWN project' end;
end $$;

update market_sources set enabled = false, updated_at = now()
where id in ('ebay_browse:ebay_gb_active', 'ebay_browse:ebay_us_active');
