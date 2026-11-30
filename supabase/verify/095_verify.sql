-- ============================================================
-- Verification for migration 095 (run after applying 095, in the Supabase
-- SQL editor: staging first, then production). One transaction, rolled back:
-- the test rows it writes never persist. Needs at least one row in pins and
-- the market_sources rows seeded by 049.
-- Expected final output: a single row 'ALL 095 CHECKS PASSED'.
-- ============================================================

begin;

-- Structure.
do $$
declare
  missing text;
begin
  select string_agg(c, ', ') into missing
  from unnest(array['buying_options', 'ebay_item_id', 'end_state', 'ended_at', 'sold_listing_id', 'end_checks']) as c
  where not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'market_listings' and column_name = c
  );
  if missing is not null then raise exception '095: missing columns: %', missing; end if;
  if not exists (select 1 from pg_constraint where conname = 'market_listing_tracking_active_only') then
    raise exception '095: constraint market_listing_tracking_active_only missing';
  end if;
  if to_regclass('public.market_listings_ebay_item_id_idx') is null then raise exception '095: ebay_item_id index missing'; end if;
  if to_regclass('public.market_listings_end_state_idx') is null then raise exception '095: end_state index missing'; end if;
  -- Still service role only (049): no anon/authenticated access added.
  if has_table_privilege('anon', 'public.market_listings', 'select')
     or has_table_privilege('authenticated', 'public.market_listings', 'select') then
    raise exception '095: market_listings readable by anon or authenticated';
  end if;
end $$;

-- Behaviour (rows written here are rolled back).
do $$
declare
  pin uuid;
  active_id uuid;
  sold_id uuid;
  got text;
  failed boolean;
begin
  select id into pin from pins limit 1;
  if pin is null then raise exception '095 verify needs at least one pin'; end if;

  insert into market_listings (source_id, external_id, pin_id, title, price, currency, price_kind, buying_options, end_state)
  values ('ebay_browse:ebay_gb_active', 'v1|123456789012|0', pin, '095 verify active', 20, 'GBP', 'active', array['FIXED_PRICE', 'BEST_OFFER'], 'active')
  returning id, ebay_item_id into active_id, got;
  if got is distinct from '123456789012' then raise exception '095: Browse ebay_item_id was %', got; end if;

  insert into market_listings (source_id, external_id, pin_id, title, price, currency, price_kind, sold_date, best_offer_accepted)
  values ('soldgraph:ebay_gb_sold', '123456789012', pin, '095 verify sold', 18, 'GBP', 'sold', now(), false)
  returning id, ebay_item_id into sold_id, got;
  if got is distinct from '123456789012' then raise exception '095: Soldgraph ebay_item_id was %', got; end if;

  update market_listings set end_state = 'sold', ended_at = now(), sold_listing_id = sold_id, end_checks = 1 where id = active_id;

  -- Non-eBay sources get no ebay_item_id.
  insert into market_listings (source_id, external_id, pin_id, title, price, currency, price_kind)
  values ('soldgraph:vinted_gb_active', '987654', pin, '095 verify vinted', 10, 'GBP', 'active')
  returning ebay_item_id into got;
  if got is not null then raise exception '095: non-eBay row got ebay_item_id %', got; end if;

  -- Rejected values.
  begin
    failed := false;
    update market_listings set buying_options = array['best offer'] where id = active_id;
  exception when check_violation then failed := true;
  end;
  if not failed then raise exception '095: lower-case buying option accepted'; end if;

  begin
    failed := false;
    update market_listings set end_state = 'gone' where id = active_id;
  exception when check_violation then failed := true;
  end;
  if not failed then raise exception '095: unknown end_state accepted'; end if;

  begin
    failed := false;
    update market_listings set buying_options = array['FIXED_PRICE'] where id = sold_id;
  exception when check_violation then failed := true;
  end;
  if not failed then raise exception '095: buying_options accepted on a sold row'; end if;

  -- Deleting the sold row clears the link.
  delete from market_listings where id = sold_id;
  if (select sold_listing_id from market_listings where id = active_id) is not null then
    raise exception '095: sold_listing_id not cleared on delete';
  end if;
end $$;

select 'ALL 095 CHECKS PASSED' as result;

rollback;
