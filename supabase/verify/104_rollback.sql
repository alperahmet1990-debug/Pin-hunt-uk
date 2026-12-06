-- ============================================================
-- Rollback for migration 104 (public list page fixes, #147).
--
-- Never applied by an agent. Run in the SQL editor of the project where 104
-- was applied. Restores 103's get_shared_list (which returns the avatar URL
-- and does not exclude private or under-18-closed accounts), drops
-- get_my_list_sharing and removes the column update grant, so Edit Profile
-- hides "Shared lists" again.
-- To remove the feature entirely, run 103_rollback.sql instead (it drops the
-- function and the columns, which also removes these grants).
-- ============================================================

do $$
begin
  if to_regprocedure('public.get_shared_list(text, text)') is null then
    raise exception 'get_shared_list is missing: 103 is not applied on this project. Nothing was changed.';
  end if;
end $$;

begin;

drop function if exists public.get_my_list_sharing();

revoke update (share_iso_list, share_trade_list) on public.profiles from authenticated;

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

revoke all on function public.get_shared_list(text, text) from public;
revoke all on function public.get_shared_list(text, text) from anon, authenticated;
grant execute on function public.get_shared_list(text, text) to service_role;

notify pgrst, 'reload schema';

commit;
