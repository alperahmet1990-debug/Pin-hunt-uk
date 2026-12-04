-- ============================================================
-- 096 behaviour check (#822). STAGING only, after 096 is applied.
--
-- Paste into the STAGING Supabase SQL editor and run. It makes a test
-- seller, listings and drafts, approves each draft as a different caller,
-- counts the photos 096 publishes, then ALWAYS ends with an error so that
-- everything it made is rolled back. Nothing is kept.
--
--   "096 CHECK PASSED (a-f; nothing kept)"  -> all cases behave as expected
--   "096 CHECK FAILED: ..."                 -> the case named is wrong
--   anything else                           -> the check could not run
--
-- Needs on staging: one admin profile, one non-admin profile, and one pin
-- with an image_url.
-- ============================================================

do $$
declare
  v_admin    uuid;
  v_user     uuid;
  v_pin      uuid;
  v_seller   uuid;
  v_n        int;
  v_sub      uuid;
  v_item     uuid;
  v_photo    uuid;
  v_case     text;
  v_expected int;
  v_caller   text;
  v_tag      text := 'zz-096-check-' || substr(md5(random()::text), 1, 8);
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
  if to_regprocedure('pinhunt_private.record_seller_draft_photo()') is null then
    raise exception '096 CHECK could not run: migration 092 is not applied.';
  end if;
  if position('service_role' in pg_get_functiondef('pinhunt_private.record_seller_draft_photo()'::regprocedure)) = 0 then
    raise exception '096 CHECK could not run: migration 096 is not applied yet.';
  end if;

  select id into v_admin from profiles where is_admin = true limit 1;
  select id into v_user from profiles where coalesce(is_admin, false) = false limit 1;
  select p.id into v_pin from pins p
   where p.image_url is not null
     and not exists (select 1 from pin_images i where i.pin_id = p.id and i.image_url = p.image_url and i.attribution_text is not null)
   limit 1;
  if v_admin is null or v_user is null or v_pin is null then
    raise exception '096 CHECK could not run: staging needs an admin profile, a non-admin profile and a pin with an image.';
  end if;

  -- Case table: name, seller status, revoked, public display, item source, eBay cleared, caller, photos expected.
  for v_case, v_caller, v_expected in
    select * from (values
      ('a non-admin collector',            'user',    0),
      ('b revoked seller, admin approves', 'admin',   0),
      ('c no public display, admin',       'admin',   0),
      ('d eBay item not cleared, admin',   'admin',   0),
      ('e active seller, admin approves',  'admin',   1),
      ('e2 active seller, service role',   'service', 1)
    ) t(c, who, n)
  loop
    -- Fresh seller per case (as postgres: no JWT, as the seller tools run).
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.role', '', true);
    perform set_config('request.jwt.claim.sub', '', true);
    insert into authorised_sellers (platform, platform_username, display_name, status, revoked_at,
                                    permission_basis, permission_evidence, allow_public_display, ebay_api_storage_cleared)
    values ('direct', v_tag || '-' || left(v_case, 2), '096 check seller',
            case when v_case like 'b%' then 'revoked' else 'active' end,
            case when v_case like 'b%' then now() end,
            'written_permission', '096 behaviour check (rolled back)',
            v_case not like 'c%', false)
    returning id into v_seller;
    insert into seller_items (seller_id, source, external_id)
    values (v_seller, case when v_case like 'd%' then 'ebay_active' else 'seller_upload' end, v_tag || '-' || left(v_case, 2))
    returning id into v_item;
    insert into seller_photos (item_id, seller_id, image_key)
    values (v_item, v_seller, v_tag || '-' || left(v_case, 2))
    returning id into v_photo;
    insert into pin_submissions (submitted_by, proposed_name, brand, front_image_path, status,
                                 source, seller_item_id, seller_photo_id, credit_text)
    values (v_admin, '096 check ' || v_case, 'Disney', 'zz-096-check/none.jpg', 'submitted',
            'authorised_seller', v_item, v_photo, '096 check credit')
    returning id into v_sub;

    -- Approve as the caller.
    if v_caller = 'service' then
      perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
      perform set_config('request.jwt.claim.role', 'service_role', true);
    else
      perform set_config('request.jwt.claims',
        json_build_object('role', 'authenticated', 'sub', case when v_caller = 'admin' then v_admin else v_user end)::text, true);
      perform set_config('request.jwt.claim.role', 'authenticated', true);
      perform set_config('request.jwt.claim.sub', (case when v_caller = 'admin' then v_admin else v_user end)::text, true);
    end if;
    update pin_submissions set status = 'approved', approved_pin_id = v_pin where id = v_sub;

    select count(*) into v_n from pin_images where description like 'Seller-sourced draft ' || v_sub || '%';
    if v_n <> v_expected then
      raise exception '096 CHECK FAILED: case % published % photo(s), expected %.', v_case, v_n, v_expected;
    end if;
    -- The next case starts from a pin with no credited copy of its image.
    delete from pin_images where description like 'Seller-sourced draft ' || v_sub || '%';
  end loop;

  -- f. Nobody signed in can call the trigger functions directly.
  if has_function_privilege('authenticated', 'pinhunt_private.guard_pin_image_attribution()', 'execute')
     or has_function_privilege('authenticated', 'pinhunt_private.guard_seller_submission_fields()', 'execute')
     or has_function_privilege('authenticated', 'pinhunt_private.record_seller_draft_photo()', 'execute')
     or has_function_privilege('anon', 'pinhunt_private.record_seller_draft_photo()', 'execute') then
    raise exception '096 CHECK FAILED: case f, a trigger function is still executable by anon or authenticated.';
  end if;

  raise exception '096 CHECK PASSED (a-f; nothing kept)';
end $$;
