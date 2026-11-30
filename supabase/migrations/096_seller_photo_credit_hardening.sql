-- ============================================================
-- Migration 096: harden seller photo credit and draft approval (#822)
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor first
-- (after 092), then the production copy (supabase/verify/production-rollout/
-- 096_seller_photo_credit_hardening.PRODUCTION.sql) as a separate, later
-- approval. Idempotent: create or replace + revoke only.
-- Rollback: supabase/verify/096_rollback.sql (restores 092's function).
--
-- What changes (nothing else; no table, column, policy or RLS change):
--   1. pinhunt_private.record_seller_draft_photo() (SECURITY DEFINER) now
--      does nothing unless the caller is the service role or an admin.
--   2. Before it inserts the public pin_images row it re-checks the seller
--      through seller_items -> authorised_sellers: status = 'active',
--      revoked_at is null, allow_public_display = true, and, for
--      eBay-sourced items, ebay_api_storage_cleared = true. A draft made
--      before a revocation therefore does not publish.
--   3. EXECUTE is revoked from public, anon and authenticated on the two
--      guard trigger functions, as 092 already did for
--      record_seller_draft_photo. Triggers keep working: they do not need
--      the caller to hold EXECUTE.
--
-- Note: inside a SECURITY DEFINER function current_user is the function
-- owner, so unlike the guard triggers this function does not accept a bare
-- SQL-editor session. Run approvals as an admin user or the service role.
--
-- Verification (staging, as the roles named; roll back the test rows):
--   a. As a signed-in non-admin collector, update a seller-sourced
--      pin_submissions row to status 'approved' with approved_pin_id set:
--      no pin_images row is created for it (select count(*) from pin_images
--      where description like 'Seller-sourced draft <submission id>%'  -> 0).
--      (Normally RLS stops this update altogether; either result is fine.)
--   b. Revoke the seller (authorised_sellers.status = 'revoked' or
--      revoked_at set), then approve its draft as an admin: no pin_images
--      row is created.
--   c. Same with allow_public_display = false: no row.
--   d. eBay-sourced item with ebay_api_storage_cleared = false: no row.
--   e. Active seller with allow_public_display = true: approval as an admin
--      creates exactly one credited pin_images row.
--   f. select has_function_privilege('authenticated',
--        'pinhunt_private.guard_pin_image_attribution()', 'execute'),
--      has_function_privilege('authenticated',
--        'pinhunt_private.guard_seller_submission_fields()', 'execute'),
--      has_function_privilege('authenticated',
--        'pinhunt_private.record_seller_draft_photo()', 'execute');  -- f, f, f
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
end $$;

begin;

create or replace function pinhunt_private.record_seller_draft_photo() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_url text;
begin
  -- Only PinHunt (service role) or an admin may publish a seller photo.
  if not (coalesce(auth.role(), '') = 'service_role' or coalesce(public.is_admin(), false)) then
    return new;
  end if;
  if new.source <> 'authorised_seller' or new.credit_text is null
     or new.status <> 'approved' or new.approved_pin_id is null
     or (old.status = 'approved' and old.approved_pin_id is not distinct from new.approved_pin_id) then
    return new;
  end if;
  -- The seller must still be allowed to have the photo shown, now.
  if not exists (
    select 1
      from seller_items si
      join authorised_sellers s on s.id = si.seller_id
     where si.id = new.seller_item_id
       and s.status = 'active'
       and s.revoked_at is null
       and s.allow_public_display = true
       and (si.source = 'seller_upload' or s.ebay_api_storage_cleared = true)
  ) then
    return new;
  end if;
  select image_url into v_url from pins where id = new.approved_pin_id;
  if v_url is null then return new; end if;
  insert into pin_images (
    pin_id, image_url, image_type, status, source, source_record_id,
    public_display_allowed, attribution_required, attribution_text,
    reviewed_by, reviewed_at, description
  )
  select new.approved_pin_id, v_url, 'front', 'approved', 'authorised_seller', new.seller_photo_id::text,
         true, true, new.credit_text, auth.uid(), now(),
         'Seller-sourced draft ' || new.id || ' (seller_items ' || coalesce(new.seller_item_id::text, '-') || ')'
  where not exists (
    select 1 from pin_images i where i.pin_id = new.approved_pin_id and i.image_url = v_url and i.attribution_text is not null
  );
  return new;
end
$fn$;

revoke all on function pinhunt_private.record_seller_draft_photo() from public, anon, authenticated;
revoke all on function pinhunt_private.guard_pin_image_attribution() from public, anon, authenticated;
revoke all on function pinhunt_private.guard_seller_submission_fields() from public, anon, authenticated;

notify pgrst, 'reload schema';

commit;
-- ============================================================
-- End of migration 096.
-- ============================================================
