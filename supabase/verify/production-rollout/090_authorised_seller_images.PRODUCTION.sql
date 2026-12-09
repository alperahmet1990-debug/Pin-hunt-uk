-- PRODUCTION COPY of supabase/migrations/090_authorised_seller_images.sql
-- Hand-made (090 has no staging guard for build-production-migrations.mjs to
-- swap): the production guard below, then 090 byte-for-byte, in one
-- transaction.
-- If the guard stops, nothing is changed.
-- Apply in the PRODUCTION SQL editor, by the maintainer only, as part of the
-- authorised seller photo rollout: 090, then 092, then 096 (PR #835), then
-- run: notify pgrst, 'reload schema';
-- Check the body matches 090: the file minus these header lines and the guard
-- block contains supabase/migrations/090_authorised_seller_images.sql unchanged.

begin;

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
  if to_regclass('public.bulk_image_items') is null then
    raise exception 'bulk_image_items (076) is missing: apply the Bulk Image Matcher migrations first. Nothing was changed.';
  end if;
  if to_regclass('public.authorised_sellers') is not null then
    raise exception 'authorised_sellers already exists here: 090 is already applied. Nothing was changed.';
  end if;
end $$;

-- ============================================================
-- Migration 090: Authorised seller image repository (staging first)
--
-- DRAFT. Never applied by an agent. Apply in the STAGING Supabase SQL
-- editor, then: notify pgrst, 'reload schema';  Production is a separate,
-- later approval.
--
-- A private store for photographs (and permitted listing information) that
-- an authorised seller has given PinHunt written permission to use, kept
-- with their provenance so they can be fed to the existing Bulk Image
-- Matcher (076) in chosen batches and reprocessed later.
-- Code: artifacts/api-server/scripts/seller-images.mjs (+ lib/seller-images.mjs).
-- Runbook: artifacts/api-server/scripts/SELLER-IMAGES.md.
--
--   authorised_sellers   one row per seller + their permission record
--   seller_items         one per eBay listing or per item in a seller's own archive:
--                        original title/description/item specifics (raw) and
--                        the attributes extracted from them
--   seller_photos        one per photograph: source URL, private copy, hashes,
--                        status, and the bulk item it was queued as
--
-- Kept apart from valuation: no prices, no market_* tables.
-- Nothing here is public: RLS on, admin read only, writes through the
-- service-role key (maintainer script). The bucket is private.
--
-- Publishing still goes through the Bulk Image Matcher's own publish step
-- (pin_images.source = 'pinhunt_bulk_upload', source_record_id = bulk item
-- id). seller_photos.bulk_item_id links that item back to its listing,
-- seller and permission.
--
-- Purely additive: three new tables, one private bucket. Run AFTER 089.
-- Renumbered from 089 (taken by 089_coverage_page_limit.sql, PR #815).
-- Already applied to STAGING on 30 Nov 2026 under the old number; every
-- statement is idempotent, so re-running it there is harmless.
--
-- Rollback (safe — nothing else references these):
--   drop table if exists seller_photos;
--   drop table if exists seller_items;
--   drop table if exists authorised_sellers;
--   -- Hosted Supabase refuses SQL deletes from storage.objects and
--   -- storage.buckets (storage.protect_delete). Empty and then delete the
--   -- 'seller-archive' bucket in the dashboard (Storage) or with the
--   -- Storage API (service role) instead.
-- ============================================================

create table if not exists authorised_sellers (
  id                          uuid        primary key default gen_random_uuid(),
  platform                    text        not null check (platform in ('ebay', 'direct')),
  -- eBay username exactly as on eBay (case-insensitive unique below).
  platform_username           text        not null check (char_length(platform_username) between 1 and 80),
  marketplace                 text        check (marketplace in ('EBAY_GB', 'EBAY_US', 'EBAY_FR', 'EBAY_DE')),
  display_name                text        not null check (char_length(display_name) between 1 and 200),
  status                      text        not null default 'active' check (status in ('active', 'suspended', 'revoked')),

  -- Permission record (copyright licence from the seller).
  permission_basis            text        not null default 'written_permission'
                                check (permission_basis in ('written_permission', 'licence', 'other')),
  permission_granted_at       date,
  -- Where the evidence is (e.g. "eBay message, 2026-11-20, screenshot in maintainer's records"). No contact details.
  permission_evidence         text        not null check (char_length(permission_evidence) between 1 and 1000),
  permission_scope            text,
  allow_public_display        boolean     not null default false,
  -- Background removal, cropping and the PinHunt watermark.
  allow_modification          boolean     not null default false,
  attribution_text            text,
  revoked_at                  timestamptz,

  -- Marketplace terms (separate from the seller's permission). Listing
  -- photos AND text retrieved through the eBay API are "eBay Content" under
  -- the eBay API License Agreement, which allows only temporary copies.
  -- The script keeps nothing from the eBay API (it only counts) until a
  -- human has recorded that review here. Until then, photos and listing
  -- information come from the seller's own files (import-files).
  ebay_api_storage_cleared    boolean     not null default false,
  ebay_api_clearance_notes    text,

  -- Daily incremental sync (designed, not built: docs/research/authorised-seller-images/INCREMENTAL-SYNC.md).
  -- Off per seller until switched on; the sync also needs ebay_api_storage_cleared.
  sync_enabled                boolean     not null default false,
  -- Newest listing start time fully processed; the next run searches from
  -- (checkpoint - overlap). Only moved forward after a run completes.
  sync_checkpoint             timestamptz,
  last_sync_started_at        timestamptz,
  last_sync_finished_at       timestamptz,
  last_sync_status            text        check (last_sync_status in ('ok', 'partial', 'failed', 'blocked')),
  last_sync_error             text,
  last_reconciled_at          timestamptz,

  notes                       text,
  created_by                  uuid        references auth.users(id) on delete set null,
  created_at                  timestamptz not null default now(),
  updated_at                  timestamptz not null default now()
);

create unique index if not exists authorised_sellers_platform_username_idx
  on authorised_sellers (platform, lower(platform_username));

create table if not exists seller_items (
  id                  uuid        primary key default gen_random_uuid(),
  seller_id           uuid        not null references authorised_sellers(id) on delete cascade,
  -- Where this item's information came from.
  source              text        not null check (source in ('ebay_active', 'ebay_ended', 'seller_upload')),
  -- eBay legacy item id, or the seller's own reference / file name stem.
  external_id         text        not null check (char_length(external_id) between 1 and 200),
  listing_url         text,
  -- Listing lifecycle, for the incremental sync and weekly reconciliation.
  listed_at           timestamptz,  -- eBay itemCreationDate / start time (null for seller files)
  listing_state       text        not null default 'active' check (listing_state in ('active', 'ended', 'unknown')),
  ended_at            timestamptz,
  -- sha1 of the ordered picture keys: a changed gallery is noticed without downloading.
  images_signature    text,
  -- Free text pre-check against the catalogue (search_catalogue_pins, no AI):
  -- decides queue priority before any AI or Pixian spend.
  catalogue_check     text        not null default 'unchecked'
                        check (catalogue_check in ('unchecked', 'missing_image', 'has_image', 'ambiguous', 'possible_new_pin', 'not_a_pin')),
  catalogue_candidates jsonb      not null default '[]'::jsonb,  -- [{pinhuntId, hasImage, score}], PinHunt ids only
  catalogue_checked_at timestamptz,
  -- Original permitted information, kept as received so it can be re-extracted.
  title               text,
  description_text    text,       -- plain text, at most 20,000 characters
  item_specifics      jsonb       not null default '{}'::jsonb,   -- {name: [values]}
  category            text,
  -- Extracted attributes (best effort; extractor_version says which rules made them).
  pin_name            text,
  characters          text[]      not null default '{}',
  franchise           text,
  release_year        integer     check (release_year is null or release_year between 1950 and 2100),
  edition_type        text,
  edition_size        integer     check (edition_size is null or edition_size > 0),
  manufacturer        text,
  release_location    text,
  series              text,
  set_name            text,
  extractor_version   integer     not null default 0,
  details_fetched_at  timestamptz,
  first_seen_at       timestamptz not null default now(),
  last_seen_at        timestamptz not null default now(),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (seller_id, source, external_id)
);

create index if not exists seller_items_seller_idx on seller_items (seller_id, created_at);
create index if not exists seller_items_listed_idx on seller_items (seller_id, listed_at desc);
create index if not exists seller_items_check_idx on seller_items (seller_id, catalogue_check);

create table if not exists seller_photos (
  id              uuid        primary key default gen_random_uuid(),
  item_id         uuid        not null references seller_items(id) on delete cascade,
  seller_id       uuid        not null references authorised_sellers(id) on delete cascade,
  position        integer     not null default 0,   -- 0 = the listing's main photo
  -- eBay picture key (/images/g/<key>/) or the archive file name: the same
  -- picture is recognised across listings before anything is downloaded.
  image_key       text        not null,
  source_url      text,
  storage_path    text,       -- seller-archive/{seller_id}/{photo_id}.{ext}
  sha256          text,
  dhash           text,       -- 64-bit perceptual hash, 16 hex characters
  width           integer,
  height          integer,
  -- 'removed': no longer on the listing at the weekly reconciliation (the stored copy is kept).
  status          text        not null default 'discovered'
                    check (status in ('discovered', 'stored', 'duplicate', 'queued', 'rejected', 'removed')),
  duplicate_of    uuid        references seller_photos(id) on delete set null,
  bulk_batch_id   uuid        references bulk_image_batches(id) on delete set null,
  bulk_item_id    uuid        references bulk_image_items(id) on delete set null,
  error           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (seller_id, image_key)
);

create unique index if not exists seller_photos_sha_idx on seller_photos (seller_id, sha256) where sha256 is not null;
create index if not exists seller_photos_status_idx on seller_photos (seller_id, status, position, created_at);

drop trigger if exists authorised_sellers_updated_at on authorised_sellers;
create trigger authorised_sellers_updated_at before update on authorised_sellers
  for each row execute function set_updated_at();
drop trigger if exists seller_items_updated_at on seller_items;
create trigger seller_items_updated_at before update on seller_items
  for each row execute function set_updated_at();
drop trigger if exists seller_photos_updated_at on seller_photos;
create trigger seller_photos_updated_at before update on seller_photos
  for each row execute function set_updated_at();

alter table authorised_sellers enable row level security;
alter table seller_items enable row level security;
alter table seller_photos enable row level security;

drop policy if exists authorised_sellers_admin_read on authorised_sellers;
create policy authorised_sellers_admin_read on authorised_sellers for select using (is_admin());
drop policy if exists seller_items_admin_read on seller_items;
create policy seller_items_admin_read on seller_items for select using (is_admin());
drop policy if exists seller_photos_admin_read on seller_photos;
create policy seller_photos_admin_read on seller_photos for select using (is_admin());

-- Private bucket; no storage policies, so only the service role reads or writes.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('seller-archive', 'seller-archive', false, 26214400, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- ── Verification ─────────────────────────────────────────────────────────────
--   select count(*) from information_schema.tables
--    where table_name in ('authorised_sellers', 'seller_items', 'seller_photos');   -- 3
--   select public from storage.buckets where id = 'seller-archive';                  -- false
-- ============================================================
-- End of migration 090.
-- ============================================================

commit;
