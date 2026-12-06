-- ============================================================
-- Migration 103: opt-in public pages for a collector's ISO and For Trade lists
-- (UX-035, #147; umbrella #73)
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor first,
-- then the production copy (supabase/verify/production-rollout/
-- 103_shared_list_pages.PRODUCTION.sql). Run AFTER 102.
-- Rollback: supabase/verify/103_rollback.sql.
--
-- What:
--   1. profiles.share_iso_list and profiles.share_trade_list: one opt-in per
--      list, both OFF by default. The owner changes them through the existing
--      "update own profile" policy (Edit Profile).
--   2. get_shared_list(p_username, p_list): SECURITY DEFINER. Returns the
--      owner's username, avatar URL and, per pin, only pinhunt_id, title, set
--      (collection) and image_url. It returns nothing (no rows) when:
--        - no profile has that username (case-insensitive),
--        - the owner has not opted in to that list,
--        - the owner is suspended,
--        - p_list is not 'iso' or 'trade'.
--      An unknown username and an opted-out list look the same, so the
--      function cannot be used to check whether a username exists.
--      An opted-in list with no pins returns one row with the pin columns
--      null, so the page can say the list is empty.
--      Only pins anyone may already read are listed (verified and
--      searchable, as in pins_public_read): archived pins stay hidden.
--      At most 200 pins, ordered by set then title.
--   3. EXECUTE only for service_role. anon and authenticated cannot call it
--      through the Supabase API, so the only way in is the API server's
--      rate-limited page at /u/<username>/<iso|trade>.
--
-- Nothing else changes: no existing column, policy, function or row. No
-- location, bio, ratings, contact settings, user ids or quantities are
-- returned.
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
end $$;

begin;

-- ── 1. Opt-in settings ───────────────────────────────────────────────────────

alter table public.profiles
  add column if not exists share_iso_list   boolean not null default false,
  add column if not exists share_trade_list boolean not null default false;

comment on column public.profiles.share_iso_list is
  'Owner opted in to a public web page of their ISO list (#147). Default off.';
comment on column public.profiles.share_trade_list is
  'Owner opted in to a public web page of their For Trade list (#147). Default off.';

-- ── 2. Read one shared list ─────────────────────────────────────────────────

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
    select p.id, p.username, p.avatar_url
    from public.profiles p
    where p_list in ('iso', 'trade')
      and p_username is not null
      and char_length(p_username) between 1 and 40
      and p.username is not null
      and lower(p.username) = lower(p_username)
      and case p_list when 'iso' then p.share_iso_list else p.share_trade_list end
      and not exists (select 1 from public.user_suspensions s where s.user_id = p.id)
    limit 1
  )
  -- A left join so an opted-in list with no pins still returns one row
  -- (pin columns null): the page then says "nothing here yet" instead of 404.
  select o.username, o.avatar_url, l.pinhunt_id, l.title, l.collection, l.image_url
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
  'Public ISO / For Trade page data (#147). Opt-in only; whitelisted fields; service_role only.';

revoke all on function public.get_shared_list(text, text) from public;
revoke all on function public.get_shared_list(text, text) from anon, authenticated;
grant execute on function public.get_shared_list(text, text) to service_role;

notify pgrst, 'reload schema';

commit;

-- ── Verification ──────────────────────────────────────────────────────────────
--   select column_name, data_type, column_default from information_schema.columns
--    where table_name = 'profiles' and column_name in ('share_iso_list', 'share_trade_list');
--     -- two boolean columns, default false
--   select has_function_privilege('anon', 'public.get_shared_list(text, text)', 'execute');          -- false
--   select has_function_privilege('authenticated', 'public.get_shared_list(text, text)', 'execute'); -- false
--   select has_function_privilege('service_role', 'public.get_shared_list(text, text)', 'execute');  -- true
--   -- A test account with share_trade_list = false:
--   select count(*) from public.get_shared_list('<username>', 'trade');   -- 0
--   update public.profiles set share_trade_list = true where username = '<username>';
--   select * from public.get_shared_list('<username>', 'trade');          -- its For Trade pins, 6 columns only
--                                                                         -- (one row, pin columns null, if it has none)
--   select count(*) from public.get_shared_list('<username>', 'iso');     -- 0 (ISO still off)
--   select count(*) from public.get_shared_list('no-such-user', 'trade'); -- 0
--   select count(*) from public.get_shared_list('<username>', 'owned');   -- 0
--   update public.profiles set share_trade_list = false where username = '<username>';
-- ============================================================
-- End of migration 103.
-- ============================================================
