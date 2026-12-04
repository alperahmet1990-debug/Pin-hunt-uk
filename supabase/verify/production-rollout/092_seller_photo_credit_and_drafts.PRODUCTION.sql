-- PRODUCTION COPY of supabase/migrations/092_seller_photo_credit_and_drafts.sql
-- Hand-made (092 has no staging guard for build-production-migrations.mjs to
-- swap): the production guard below, then 092 byte-for-byte. 092 runs in its
-- own transaction (its begin/commit); the guard runs first and stops the
-- editor before it starts.
-- If the guard stops, nothing is changed.
-- Apply in the PRODUCTION SQL editor, by the maintainer only, as part of the
-- authorised seller photo rollout: 090, then 092, then 096 (PR #835), then
-- run: notify pgrst, 'reload schema';
-- Check the body matches 092: the file minus these header lines and the guard
-- block contains supabase/migrations/092_seller_photo_credit_and_drafts.sql unchanged.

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
  if to_regclass('public.seller_photos') is null then
    raise exception 'seller_photos is missing: apply 090 first. Nothing was changed.';
  end if;
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'pin_images' and column_name = 'attribution_text') then
    raise exception 'pin_images.attribution_text already exists here: 092 is already applied. Nothing was changed.';
  end if;
end $$;

-- ============================================================
-- Migration 092: authorised seller photo credit + seller-sourced pin drafts (#813)
--
-- DRAFT. Never applied by an agent. Apply in the STAGING Supabase SQL
-- editor first (after 090), then production as a separate, later step.
--
-- 1. Credit. pin_images.attribution_text: the public credit shown under a
--    pin's photo in the app ("Photo: <text>"). Set only by the API server
--    (service role) or an admin: a guard trigger refuses it from anyone else,
--    so a collector can't credit their own contribution to a seller.
--    - Bulk Image Matcher publishing sets it when the bulk item came from an
--      authorised seller (seller_photos.bulk_item_id) whose row allows public
--      display: authorised_sellers.attribution_text, else display_name.
--    - Existing published seller photos are backfilled below.
--
-- 2. Drafts. A seller listing that matches no catalogue pin
--    (seller_items.catalogue_check = 'possible_new_pin') but has enough
--    detail becomes a pin_submissions row (status 'submitted') through the
--    seller-images CLI's `drafts` command. It goes through the existing admin
--    review (Admin → submissions → Approve & add to catalogue); nothing is
--    public until an admin approves it.
--    - pin_submissions.source            'user' (default) | 'authorised_seller'
--    - pin_submissions.seller_item_id    the listing it came from
--    - pin_submissions.seller_photo_id   the seller photo used
--    - pin_submissions.credit_text       the credit to show once approved
--    These four can only be set by the service role or an admin (guard
--    trigger), so users can't pass off a submission as seller-sourced.
--    - When such a submission is approved (approved_pin_id set), a trigger
--      records the pin's photo in pin_images with the seller's credit
--      (source 'authorised_seller').
--
-- Additive: one column on pin_images; four on pin_submissions; one
-- catalogue source; three trigger functions; one partial unique index. No
-- policy changes: pin_images_public_read (038) already shows public rows.
--
-- Rollback (in order):
--   drop trigger if exists pin_submissions_seller_approved on pin_submissions;
--   drop function if exists pinhunt_private.record_seller_draft_photo();
--   drop trigger if exists pin_submissions_seller_fields_guard on pin_submissions;
--   drop function if exists pinhunt_private.guard_seller_submission_fields();
--   drop trigger if exists pin_images_attribution_guard on pin_images;
--   drop function if exists pinhunt_private.guard_pin_image_attribution();
--   drop index if exists pin_submissions_seller_item_unique;
--   alter table pin_submissions drop column if exists credit_text, drop column if exists seller_photo_id,
--     drop column if exists seller_item_id, drop column if exists source;
--   alter table pin_images drop column if exists attribution_text;
--   -- only if no pin_images row uses it:
--   delete from catalogue_sources where id = 'authorised_seller';
-- ============================================================

create schema if not exists pinhunt_private;
revoke all on schema pinhunt_private from public, anon, authenticated;

begin;

-- ── 1. Credit on pin_images ──────────────────────────────────────────────────

alter table pin_images
  add column if not exists attribution_text text
    check (attribution_text is null or char_length(attribution_text) between 1 and 120);

comment on column pin_images.attribution_text is
  'Public credit shown under the photo ("Photo: <text>"). Set by the API server or an admin only (092).';

create or replace function pinhunt_private.guard_pin_image_attribution() returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
begin
  if new.attribution_text is distinct from (case when tg_op = 'UPDATE' then old.attribution_text else null end)
     and not (coalesce(auth.role(), '') = 'service_role' or coalesce(public.is_admin(), false)
              or current_user in ('postgres', 'supabase_admin')) then
    raise exception 'Only PinHunt can set a photo credit.' using errcode = '42501';
  end if;
  return new;
end
$fn$;

drop trigger if exists pin_images_attribution_guard on pin_images;
create trigger pin_images_attribution_guard
  before insert or update of attribution_text on pin_images
  for each row execute function pinhunt_private.guard_pin_image_attribution();

-- Source for photos that come in through an approved seller-sourced draft.
insert into catalogue_sources (
  id, display_name, attribution_text, rights_basis, exact_license_variant,
  public_display_allowed, storage_allowed, app_use_allowed, attribution_required, notes
) values (
  'authorised_seller',
  'Authorised seller photos',
  null,
  'Written permission from the seller, recorded per seller in authorised_sellers (090)',
  null,
  true, true, true, true,
  'The credit for each photo is pin_images.attribution_text. Only sellers with allow_public_display are credited publicly.'
) on conflict (id) do nothing;

-- ── 2. Seller-sourced drafts on pin_submissions ──────────────────────────────

alter table pin_submissions
  add column if not exists source text not null default 'user'
    check (source in ('user', 'authorised_seller')),
  add column if not exists seller_item_id uuid references seller_items(id) on delete set null,
  add column if not exists seller_photo_id uuid references seller_photos(id) on delete set null,
  add column if not exists credit_text text
    check (credit_text is null or char_length(credit_text) between 1 and 120);

-- One draft per listing (a re-run of `drafts` never adds a second).
create unique index if not exists pin_submissions_seller_item_unique
  on pin_submissions (seller_item_id) where seller_item_id is not null;

create or replace function pinhunt_private.guard_seller_submission_fields() returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  changed boolean;
begin
  if tg_op = 'INSERT' then
    changed := new.source <> 'user' or new.seller_item_id is not null
               or new.seller_photo_id is not null or new.credit_text is not null;
  else
    changed := new.source is distinct from old.source or new.seller_item_id is distinct from old.seller_item_id
               or new.seller_photo_id is distinct from old.seller_photo_id or new.credit_text is distinct from old.credit_text;
  end if;
  if changed and not (coalesce(auth.role(), '') = 'service_role' or coalesce(public.is_admin(), false)
                      or current_user in ('postgres', 'supabase_admin')) then
    raise exception 'Only PinHunt can mark a submission as seller-sourced.' using errcode = '42501';
  end if;
  return new;
end
$fn$;

drop trigger if exists pin_submissions_seller_fields_guard on pin_submissions;
create trigger pin_submissions_seller_fields_guard
  before insert or update on pin_submissions
  for each row execute function pinhunt_private.guard_seller_submission_fields();

-- When an admin approves a seller-sourced draft, record the new pin's photo
-- with the seller's credit. Runs after the admin screen has created the pin
-- (with its photo) and linked it (approved_pin_id). Does nothing for user
-- submissions, without a credit, or when the pin has no photo yet.
create or replace function pinhunt_private.record_seller_draft_photo() returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_url text;
begin
  if new.source <> 'authorised_seller' or new.credit_text is null
     or new.status <> 'approved' or new.approved_pin_id is null
     or (old.status = 'approved' and old.approved_pin_id is not distinct from new.approved_pin_id) then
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

drop trigger if exists pin_submissions_seller_approved on pin_submissions;
create trigger pin_submissions_seller_approved
  after update of status, approved_pin_id on pin_submissions
  for each row execute function pinhunt_private.record_seller_draft_photo();

-- ── 3. Backfill: credit seller photos already published by the matcher ──────

update pin_images i
   set attribution_text = left(coalesce(nullif(trim(s.attribution_text), ''), s.display_name), 120),
       attribution_required = true
  from seller_photos p
  join authorised_sellers s on s.id = p.seller_id
 where i.source = 'pinhunt_bulk_upload'
   and p.bulk_item_id is not null
   and i.source_record_id = p.bulk_item_id::text
   and s.allow_public_display
   and s.status = 'active'
   and i.attribution_text is null;

notify pgrst, 'reload schema';

commit;

-- ── Verification ──────────────────────────────────────────────────────────────
--   select count(*) from pin_images where attribution_text is not null;   -- backfilled seller photos
--   select column_name from information_schema.columns
--    where table_name = 'pin_submissions' and column_name in ('source', 'seller_item_id', 'seller_photo_id', 'credit_text'); -- 4
--   As a signed-in collector (not admin), inserting a pin_submissions row
--   with source = 'authorised_seller' fails with "Only PinHunt can mark a
--   submission as seller-sourced."
-- ============================================================
-- End of migration 092.
-- ============================================================
