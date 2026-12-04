-- ============================================================
-- Migration 099: credit the catalogue photos that have no credit yet
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor first,
-- then the production copy (supabase/verify/production-rollout/
-- 099_photo_credits.PRODUCTION.sql). Run AFTER 092.
-- Rollback: supabase/verify/099_rollback.sql.
--
-- Why: the app shows "Photo: <credit>" from pin_images.attribution_text (092).
-- Only authorised sellers' photos had one. New photos now get a credit when
-- they are published (clean-catalogue-images.mjs, the Bulk Image Matcher);
-- this sets it on the ones already live:
--   - Collectible PinTrader photos      -> 'Collectible PinTrader'
--   - Bulk Image Matcher photos that
--     didn't come from a seller         -> 'PinHunt admin'
-- Only approved, public rows without a credit are changed. Seller credits,
-- community photos and Pin & Pop reference rows are left as they are.
--
-- What: data only, no schema change.
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
end $$;

begin;

update pin_images
   set attribution_text = 'Collectible PinTrader', attribution_required = true
 where source = 'collectible_pintrader'
   and status = 'approved' and public_display_allowed = true
   and attribution_text is null;

update pin_images
   set attribution_text = 'PinHunt admin', attribution_required = true
 where source = 'pinhunt_bulk_upload'
   and status = 'approved' and public_display_allowed = true
   and attribution_text is null;

commit;

-- ── Verification ──────────────────────────────────────────────────────────────
--   select source, attribution_text, count(*) from pin_images
--    where status = 'approved' and public_display_allowed
--    group by 1, 2 order by 1, 2;
--   -- collectible_pintrader | Collectible PinTrader | ...
--   -- pinhunt_bulk_upload   | PinHunt admin         | ...  (plus one row per seller credit)
