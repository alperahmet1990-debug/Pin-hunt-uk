-- ============================================================
-- Migration 104: fixes to the public ISO / For Trade list pages (#147)
-- From the post-merge security review of PR #910 (6 Dec 2026).
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor with or
-- straight after 103, then the production copy (supabase/verify/
-- production-rollout/104_shared_list_fixes.PRODUCTION.sql) with or after 103
-- there. Needs 063 (profile column lists), 073 (age_declined_at) and 103.
-- Rollback: supabase/verify/104_rollback.sql.
--
-- What:
--   1. Lets the owner read and change the two opt-in columns from 103.
--      Since 063, signed-in clients only reach the profile columns listed one
--      by one, and 103 didn't add its columns, so Edit Profile couldn't read
--      or save the setting.
--        - Read: get_my_list_sharing(), SECURITY DEFINER, returns only the
--          caller's own two flags (as get_my_postcode, 062). No column select
--          grant, so other users can't see who has opted in.
--        - Change: update grant on the two columns, as 068 did for
--          home_market. The existing row policy (profiles_update_own,
--          id = auth.uid()) limits it to your own profile.
--   2. get_shared_list also returns nothing when the owner:
--        - had their account closed as under 18 (age_declined_at, 073),
--        - has a private profile (profile_visibility = 'private').
--   3. get_shared_list no longer returns the avatar URL (always null): the
--      storage path holds the account's user id. The column stays so the
--      function's signature is unchanged.
--
-- Nothing else changes: no rows, no other column, policy or function.
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
end $$;

begin;

-- ── 1. The owner can read and change their own opt-ins ──────────────────────

grant update (share_iso_list, share_trade_list) on public.profiles to authenticated;

create or replace function public.get_my_list_sharing()
returns table (share_iso_list boolean, share_trade_list boolean)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.share_iso_list, p.share_trade_list
  from public.profiles p
  where p.id = auth.uid();
$$;

comment on function public.get_my_list_sharing() is
  'The signed-in collector''s own public list page opt-ins (#147). Owner only.';

revoke all on function public.get_my_list_sharing() from public, anon;
grant execute on function public.get_my_list_sharing() to authenticated;

-- ── 2 and 3. Read one shared list ────────────────────────────────────────────

create or replace function public.get_shared_list(p_username text, p_list text)
returns table (
  username    text,
  avatar_url  text,
  pinhunt_id  text,
  title       text,
  set_name    text,
  image_url   text
)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with owner as (
    select p.id, p.username
    from public.profiles p
    where p_list in ('iso', 'trade')
      and p_username is not null
      and char_length(p_username) between 1 and 40
      and p.username is not null
      and lower(p.username) = lower(p_username)
      and case p_list when 'iso' then p.share_iso_list else p.share_trade_list end
      and p.age_declined_at is null
      and p.profile_visibility = 'public'
      and not exists (select 1 from public.user_suspensions s where s.user_id = p.id)
    limit 1
  )
  -- A left join so an opted-in list with no pins still returns one row
  -- (pin columns null): the page then says "nothing here yet" instead of 404.
  select o.username, null::text, l.pinhunt_id, l.title, l.collection, l.image_url
  from owner o
  left join lateral (
    select pin.pinhunt_id, pin.title, pin.collection, pin.image_url
    from public.user_pins up
    join public.pins pin
      on pin.id = up.pin_id
     and pin.verification_status = 'verified'
     and pin.is_searchable = true
    where up.user_id = o.id
      and up.status = case p_list when 'iso' then 'wanted' else 'for_trade' end
    order by pin.collection, pin.title, pin.pinhunt_id
    limit 200
  ) l on true
  order by l.collection, l.title, l.pinhunt_id;
$$;

comment on function public.get_shared_list(text, text) is
  'Public ISO / For Trade page data (#147). Opt-in, public, adult, unsuspended owners only; whitelisted fields, no avatar; service_role only.';

-- create or replace keeps the grants from 103; restate them so this file is
-- safe on its own.
revoke all on function public.get_shared_list(text, text) from public;
revoke all on function public.get_shared_list(text, text) from anon, authenticated;
grant execute on function public.get_shared_list(text, text) to service_role;

notify pgrst, 'reload schema';

commit;

-- ── Verification ──────────────────────────────────────────────────────────────
--   select has_column_privilege('authenticated', 'public.profiles', 'share_trade_list', 'select'); -- false
--   select has_column_privilege('authenticated', 'public.profiles', 'share_trade_list', 'update'); -- true
--   select has_function_privilege('anon', 'public.get_my_list_sharing()', 'execute');           -- false
--   select has_function_privilege('authenticated', 'public.get_my_list_sharing()', 'execute');  -- true
--   select * from public.get_my_list_sharing();  -- in the SQL editor (no auth.uid()): no rows
--   select has_function_privilege('anon', 'public.get_shared_list(text, text)', 'execute');          -- false
--   select has_function_privilege('authenticated', 'public.get_shared_list(text, text)', 'execute'); -- false
--   -- A public, adult test account with share_trade_list = true:
--   select * from public.get_shared_list('<username>', 'trade');  -- its pins; avatar_url null
--   update public.profiles set profile_visibility = 'private' where username = '<username>';
--   select count(*) from public.get_shared_list('<username>', 'trade');  -- 0
--   update public.profiles set profile_visibility = 'public' where username = '<username>';
--   update public.profiles set share_trade_list = false where username = '<username>';
--   Then in the app, signed in as that account: Edit Profile shows "Shared lists"
--   and turning a list on is saved.
-- ============================================================
-- End of migration 104.
-- ============================================================
