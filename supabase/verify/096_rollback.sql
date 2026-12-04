-- ============================================================
-- Rollback for migration 096 -> back to 092's record_seller_draft_photo().
--
-- Never applied by an agent. Run in the SQL editor of the project where 096
-- was applied (staging first). Restores the function exactly as in 092 and
-- the default EXECUTE grants on the two guard functions, in one transaction.
-- Exactness is checked by scripts/catalogue-gap/production-import.test.mjs.
-- This brings back the weaker approval path: use it only while the cause of
-- a problem is fixed.
-- ============================================================

begin;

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
grant execute on function pinhunt_private.guard_pin_image_attribution() to public;
grant execute on function pinhunt_private.guard_seller_submission_fields() to public;

notify pgrst, 'reload schema';

commit;
