-- ============================================================
-- Migration 093: authorised seller sold-listing history via Soldgraph
--
-- DRAFT. Never applied by an agent. Apply in the STAGING Supabase SQL
-- editor after 090 (and 092). Production is a separate, later approval.
-- Code: artifacts/api-server/scripts/seller-images.mjs (sold-probe,
-- sold-sync, sold-pilot) + scripts/lib/seller-sold.mjs.
-- Runbook: artifacts/api-server/scripts/SELLER-IMAGES.md, "Sold listings".
--
-- Soldgraph's /v1/ebay/sold now filters by seller, so an authorised seller's
-- sold listings of the last ~90 days (titles, item numbers, sold dates and
-- one eBay-hosted photo each) can feed the same repository as their active
-- listings, and from there the same precheck → store-photos → queue →
-- Bulk Image Matcher → admin approval path. Nothing here publishes.
--
-- What (additive):
--   authorised_sellers
--     soldgraph_cleared          a human has reviewed that keeping Soldgraph-
--                                sourced listing data and photos for this seller
--                                is allowed (in addition to the seller's own
--                                permission and the eBay API-terms review).
--                                Sold listings are only kept when this AND
--                                ebay_api_storage_cleared are true.
--     soldgraph_clearance_notes  where that review is recorded (no contact details)
--     sold_sync_enabled          include this seller in `sold-sync --all-enabled`
--                                (the recurring incremental sync); new sellers
--                                need no code change, only this flag
--     sold_sync_state            per Soldgraph country: resumable backfill
--                                position (next_page), newest sold date seen
--                                (incremental checkpoint), last run counts
--   seller_items
--     sold_at                    when the listing sold (Soldgraph sold_date)
--     provenance                 where the row came from: provider, route,
--                                countries seen in, first/last seen, request ids
--     ebay_item_id               (generated) the plain eBay item number, from
--                                "v1|<n>|0" (Browse) or "<n>" (Soldgraph), so a
--                                listing seen active and sold, or in several
--                                marketplaces, is one row
--
-- RLS is unchanged (admin read only; writes by the service-role script).
--
-- Rollback (safe — nothing else references these):
--   drop index if exists seller_items_ebay_item_id_idx;
--   alter table seller_items drop column if exists ebay_item_id,
--     drop column if exists provenance, drop column if exists sold_at;
--   alter table authorised_sellers drop column if exists sold_sync_state,
--     drop column if exists sold_sync_enabled, drop column if exists soldgraph_clearance_notes,
--     drop column if exists soldgraph_cleared;
-- ============================================================

begin;

alter table authorised_sellers
  add column if not exists soldgraph_cleared boolean not null default false,
  add column if not exists soldgraph_clearance_notes text,
  add column if not exists sold_sync_enabled boolean not null default false,
  add column if not exists sold_sync_state jsonb not null default '{}'::jsonb;

comment on column authorised_sellers.soldgraph_cleared is
  'Human review recorded: Soldgraph-sourced sold listings and photos for this seller may be kept (093). Needs ebay_api_storage_cleared too.';
comment on column authorised_sellers.sold_sync_state is
  'Per Soldgraph country: {next_page, backfill_done, newest_sold_at, last_run_at, pages, rows} (093).';

alter table seller_items
  add column if not exists sold_at timestamptz,
  add column if not exists provenance jsonb not null default '{}'::jsonb,
  add column if not exists ebay_item_id text generated always as (
    case
      when external_id ~ '^v1\|[0-9]+\|' then split_part(external_id, '|', 2)
      when external_id ~ '^[0-9]+$' then external_id
    end
  ) stored;

create index if not exists seller_items_ebay_item_id_idx
  on seller_items (seller_id, ebay_item_id) where ebay_item_id is not null;

notify pgrst, 'reload schema';

commit;

-- ── Verification ──────────────────────────────────────────────────────────────
--   select column_name from information_schema.columns
--    where table_name = 'authorised_sellers' and column_name like 'sold%' or column_name like 'soldgraph%'; -- 4
--   select external_id, ebay_item_id from seller_items where source = 'ebay_active' limit 5;
--     -- ebay_item_id is the middle part of "v1|<n>|0"
-- ============================================================
-- End of migration 093.
-- ============================================================
