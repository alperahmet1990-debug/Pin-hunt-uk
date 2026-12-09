-- ============================================================
-- Migration 100: index seller_photos.bulk_item_id
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor first.
-- Production gets the same index once the matcher's photos are promoted there
-- (the promote and publish scripts look photos up the same way).
-- Rollback: drop index if exists seller_photos_bulk_item_idx;
--
-- Why: the Bulk Image Matcher finds each photo's seller listing with
-- seller_photos.bulk_item_id (auto-confirm, draft pins, the listing panel,
-- the photo credit at publish). Nothing indexed that column, so each lookup
-- read the whole table, and under load it hit the statement timeout: the
-- "No match" drafts view never loaded.
--
-- What: one index, no data change. Writes to seller_photos wait for the few
-- seconds it takes to build.
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
end $$;

create index if not exists seller_photos_bulk_item_idx
  on seller_photos (bulk_item_id) where bulk_item_id is not null;
