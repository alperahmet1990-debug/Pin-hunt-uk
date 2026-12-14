-- ============================================================
-- Migration 132: account-deletion retention follow-ups (after 128–130, which
-- were applied on staging and production on 14 Dec 2026). #1158, #1159,
-- #1160; review findings on #1170.
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor, run
-- supabase/verify/132_verify.sql there, then:
--   notify pgrst, 'reload schema';
-- Production is a separate approval.
--
-- What changes (no table or data changes; functions and triggers only):
--   1. Moderation holds apply once the new account has confirmed its email
--      address, not when the profile is created: at sign-up when
--      confirmation is automatic, later otherwise, and on a confirmed
--      address change. An unconfirmed sign-up learns nothing. The carried-
--      over suspension's reason is a fixed "Carried over from a deleted
--      account."; the moderator's original reason stays in the hold.
--      (The trigger moves from public.profiles to auth.users.)
--   2. pinhunt_private.is_client_request(): any request from the app, signed
--      in or not. The retention guards (messages, trades, reports) and the
--      clock triggers use it instead of "no user id", so an anon request is
--      treated as a client too. The guards become SECURITY DEFINER so they
--      can call it.
--   3. prepare_account_deletion and run_retention_purge refuse an app
--      request inside the function as well as through their grants.
--      run_retention_purge is redefined in full from 130 (every step kept).
--   4. The report archive (130) uses a report's account-deletion clock only
--      when a collector on it is actually gone. A deletion that stopped
--      before the account went leaves the clock set with both collectors
--      still there; such a report is now archived like any other, with its
--      real closing date. The archive keeps the deletion clock only when the
--      reported collector is gone (the record is about a deleted account,
--      kept 12 months from the deletion, as the delete-account page says);
--      otherwise closed_at is the closing date, so the copy is kept 12
--      months from then.
--
-- Rollback at the bottom.
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
  if to_regclass('public.report_archive') is null
     or to_regprocedure('public.guard_trade_retention()') is null
     or to_regprocedure('pinhunt_private.hmac_sha256(bytea, bytea)') is null then
    raise exception 'Migrations 128–130 are not applied. Nothing was changed.';
  end if;
end $$;

begin;

-- ── 1. Who is calling ────────────────────────────────────────────────────────
create or replace function pinhunt_private.is_client_request()
returns boolean language sql stable
set search_path = '' as $$
  select auth.uid() is not null
      or coalesce(nullif(current_setting('request.jwt.claims', true), '')::json->>'role', '') in ('anon', 'authenticated')
      or current_user in ('anon', 'authenticated')
$$;
revoke all on function pinhunt_private.is_client_request() from public, anon, authenticated;

-- ── 2. Retention guards and clock triggers ───────────────────────────────────
create or replace function public.guard_conversation_message_retention()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  if pinhunt_private.is_client_request() then
    if tg_op = 'INSERT' then
      new.sender_deleted_at := null;
      new.text_cleared_at := null;
    else
      new.sender_deleted_at := old.sender_deleted_at;
      new.text_cleared_at := old.text_cleared_at;
    end if;
  elsif tg_op = 'UPDATE' and old.sender_id is not null and new.sender_id is null then
    -- The sender's account was actually removed (the foreign key cleared the
    -- id): the 90 days start now, if prepare_account_deletion hasn't already.
    new.sender_deleted_at := coalesce(old.sender_deleted_at, now());
  end if;
  return new;
end;
$$;
revoke all on function public.guard_conversation_message_retention() from public, anon, authenticated;
drop trigger if exists guard_conversation_message_retention_trigger on public.conversation_messages;
create trigger guard_conversation_message_retention_trigger
  before insert or update on public.conversation_messages
  for each row execute function public.guard_conversation_message_retention();

create or replace function public.trades_party_removed()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  if not pinhunt_private.is_client_request()
     and ((old.initiator_id is not null and new.initiator_id is null)
       or (old.recipient_id is not null and new.recipient_id is null)) then
    new := jsonb_populate_record(new, pinhunt_private.trade_clear_patch());
    new.counterparty_deleted_at := coalesce(old.counterparty_deleted_at, now());
  end if;
  return new;
end;
$$;
revoke all on function public.trades_party_removed() from public, anon, authenticated;
drop trigger if exists trades_party_removed_trigger on public.trades;
create trigger trades_party_removed_trigger
  before update of initiator_id, recipient_id on public.trades
  for each row execute function public.trades_party_removed();

create or replace function public.user_reports_party_removed()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  if not pinhunt_private.is_client_request()
     and ((old.reporter_id is not null and new.reporter_id is null)
       or (old.reported_user_id is not null and new.reported_user_id is null)) then
    new.account_deleted_at := coalesce(old.account_deleted_at, now());
  end if;
  return new;
end;
$$;
revoke all on function public.user_reports_party_removed() from public, anon, authenticated;
drop trigger if exists user_reports_party_removed_trigger on public.user_reports;
create trigger user_reports_party_removed_trigger
  before update of reporter_id, reported_user_id on public.user_reports
  for each row execute function public.user_reports_party_removed();

create or replace function public.guard_trade_retention()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  if pinhunt_private.is_client_request() then
    if tg_op = 'INSERT' then
      new.counterparty_deleted_at := null;
    else
      new.counterparty_deleted_at := old.counterparty_deleted_at;
      if (old.initiator_id is not null and new.initiator_id is null)
         or (old.recipient_id is not null and new.recipient_id is null) then
        raise exception 'A trade keeps both collectors' using errcode = '42501';
      end if;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_trade_retention() from public, anon, authenticated;
drop trigger if exists guard_trade_retention_trigger on public.trades;
create trigger guard_trade_retention_trigger
  before insert or update on public.trades
  for each row execute function public.guard_trade_retention();

create or replace function public.guard_report_retention()
returns trigger language plpgsql security definer
set search_path = public, pg_temp as $$
begin
  if pinhunt_private.is_client_request() then
    if tg_op = 'INSERT' then
      new.account_deleted_at := null;
    else
      new.account_deleted_at := old.account_deleted_at;
      if (old.reporter_id is not null and new.reporter_id is null)
         or (old.reported_user_id is not null and new.reported_user_id is null) then
        raise exception 'A report keeps both collectors' using errcode = '42501';
      end if;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.guard_report_retention() from public, anon, authenticated;
drop trigger if exists guard_report_retention_trigger on public.user_reports;
create trigger guard_report_retention_trigger
  before insert or update on public.user_reports
  for each row execute function public.guard_report_retention();

-- ── 3. Moderation holds on a confirmed address ───────────────────────────────
-- A new account whose email matches a live hold gets the same state back.
-- Never blocks a sign-up: any error here is reported as a warning only.
-- Runs when an address is confirmed (at sign-up if confirmation is
-- automatic, or later), and when a confirmed address changes.
create or replace function pinhunt_private.apply_moderation_holds()
returns trigger language plpgsql security definer
set search_path = '' as $$
declare
  v_hash text;
  h record;
begin
  if new.email_confirmed_at is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.email_confirmed_at is not null
     and old.email is not distinct from new.email then
    return new;
  end if;
  begin
    v_hash := pinhunt_private.moderation_email_hash(new.email);
    if v_hash is null then
      return new;
    end if;
    for h in
      select kind from public.moderation_holds
       where email_hash = v_hash and expires_at > now()
    loop
      if h.kind = 'suspension' then
        insert into public.user_suspensions (user_id, suspended_by, reason)
        values (new.id, null, 'Carried over from a deleted account.')
        on conflict (user_id) do nothing;
      elsif h.kind = 'under_18' then
        update public.profiles set age_declined_at = coalesce(age_declined_at, now()) where id = new.id;
      end if;
    end loop;
  exception when others then
    raise warning 'apply_moderation_holds skipped (%)', sqlstate;
  end;
  return new;
end;
$$;
revoke all on function pinhunt_private.apply_moderation_holds() from public, anon, authenticated;
drop trigger if exists profiles_apply_moderation_holds on public.profiles;
-- After on_auth_user_created (056), which makes the profile: triggers fire
-- in name order.
drop trigger if exists pinhunt_apply_moderation_holds on auth.users;
create trigger pinhunt_apply_moderation_holds
  after insert or update of email_confirmed_at, email on auth.users
  for each row execute function pinhunt_private.apply_moderation_holds();

-- ── 4. Service-role-only functions check the caller too ──────────────────────
create or replace function public.prepare_account_deletion(p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_audit_id      uuid;
  v_posts         integer;
  v_comments      integer;
  v_messages      integer;
  v_conversations integer;
  v_trades        integer;
  v_trades_kept   integer;
  v_holds         integer := 0;
  v_hash          text;
  v_suspension    user_suspensions%rowtype;
  v_declined_at   timestamptz;
  v_clear         text;
begin
  if pinhunt_private.is_client_request() then
    raise exception 'Service role only' using errcode = '42501';
  end if;
  if p_user is null then
    raise exception 'user id required' using errcode = '22004';
  end if;

  if not exists (select 1 from auth.users where id = p_user) then
    return jsonb_build_object('status', 'not_found');
  end if;

  -- The App Creator role can only be changed in the database console (040).
  if exists (select 1 from profiles where id = p_user and is_app_creator) then
    return jsonb_build_object('status', 'refused', 'reason', 'app_creator');
  end if;

  -- Pins may be in the post, so the other collector still needs this trade.
  if exists (
    select 1 from trades
    where (initiator_id = p_user or recipient_id = p_user)
      and status in ('accepted', 'problem')
  ) then
    return jsonb_build_object('status', 'refused', 'reason', 'open_trade');
  end if;

  -- Photo messages point at the user's community-photos folder, which the
  -- API removes. Keep the message text, drop the attachments.
  update conversation_messages
     set message_type = 'text',
         pin_ids = '[]'::jsonb,
         for_trade_pin_ids = '[]'::jsonb,
         photo_urls = '[]'::jsonb
   where sender_id = p_user
     and message_type = 'photo';

  -- Messages: the other collector keeps the text for 90 days (#1158).
  update conversation_messages
     set sender_deleted_at = now()
   where sender_id = p_user and sender_deleted_at is null;

  update community_posts
     set photos = '[]'::jsonb
   where author_id = p_user
     and photos <> '[]'::jsonb;

  delete from pin_images
   where uploaded_by = p_user
     and status <> 'approved';

  -- Trades (#1160). Waiting proposals, and trades whose other collector has
  -- already gone, are deleted (items and messages cascade).
  delete from trades
   where (initiator_id = p_user or recipient_id = p_user)
     and (status = 'pending'
          or (initiator_id = p_user and recipient_id is null)
          or (recipient_id = p_user and initiator_id is null));
  get diagnostics v_trades = row_count;

  -- Ended trades stay with the other collector as a minimal record. The
  -- deleted collector's id is cleared by the foreign key. Every nullable
  -- column not on the keep-list is cleared, read from the live table so
  -- columns from before our migrations are covered.
  select string_agg(format('%I = null', c.column_name), ', ' order by c.column_name)
    into v_clear
    from information_schema.columns c
   where c.table_schema = 'public' and c.table_name = 'trades' and c.is_nullable = 'YES'
     and c.column_name <> all (pinhunt_private.trade_keep_columns());
  execute format(
    'update public.trades set counterparty_deleted_at = now()%s
      where (initiator_id = $1 or recipient_id = $1)
        and status in (''completed'', ''cancelled'', ''rejected'')',
    coalesce(', ' || v_clear, ''))
    using p_user;
  get diagnostics v_trades_kept = row_count;
  delete from trade_messages
   where trade_id in (select id from trades
                       where (initiator_id = p_user or recipient_id = p_user)
                         and counterparty_deleted_at is not null);

  -- Reports (#1159): kept for 12 months after the deletion.
  update user_reports
     set account_deleted_at = coalesce(account_deleted_at, now())
   where reporter_id = p_user or reported_user_id = p_user;

  -- Suspensions and under-18 closures (#1159): a hold for 12 months.
  select * into v_suspension from user_suspensions where user_id = p_user;
  select age_declined_at into v_declined_at from profiles where id = p_user;
  if v_suspension.user_id is not null or v_declined_at is not null then
    select pinhunt_private.moderation_email_hash(email) into v_hash from auth.users where id = p_user;
  end if;
  if v_hash is not null and v_suspension.user_id is not null then
    insert into moderation_holds (email_hash, kind, reason, held_since, account_deleted_at, expires_at)
    values (v_hash, 'suspension', v_suspension.reason, v_suspension.created_at, now(), now() + interval '12 months')
    on conflict (email_hash, kind) do update
      set reason = excluded.reason, held_since = excluded.held_since,
          account_deleted_at = excluded.account_deleted_at, expires_at = excluded.expires_at;
    v_holds := v_holds + 1;
  end if;
  if v_hash is not null and v_declined_at is not null then
    insert into moderation_holds (email_hash, kind, reason, held_since, account_deleted_at, expires_at)
    values (v_hash, 'under_18', null, v_declined_at, now(), now() + interval '12 months')
    on conflict (email_hash, kind) do update
      set held_since = excluded.held_since,
          account_deleted_at = excluded.account_deleted_at, expires_at = excluded.expires_at;
    v_holds := v_holds + 1;
  end if;

  select count(*) into v_posts from community_posts where author_id = p_user;
  select count(*) into v_comments from post_comments where author_id = p_user;
  select count(*) into v_messages from conversation_messages where sender_id = p_user;
  select count(*) into v_conversations from conversations
   where participant_a_id = p_user or participant_b_id = p_user;

  -- A retry after a failed attempt reuses that attempt's audit row.
  select id into v_audit_id
    from account_deletions
   where user_id = p_user and status in ('started', 'failed')
   order by requested_at desc
   limit 1;

  if v_audit_id is null then
    insert into account_deletions (user_id) values (p_user)
    returning id into v_audit_id;
  end if;

  update account_deletions
     set status = 'started',
         details = details || jsonb_build_object(
           'posts', v_posts,
           'comments', v_comments,
           'messages', v_messages,
           'conversations', v_conversations,
           'trades', v_trades + coalesce((details ->> 'trades')::integer, 0),
           'trades_kept', v_trades_kept,
           'holds', v_holds)
   where id = v_audit_id;

  return jsonb_build_object(
    'status', 'ready',
    'audit_id', v_audit_id,
    'posts', v_posts,
    'comments', v_comments,
    'messages', v_messages,
    'conversations', v_conversations,
    'trades', v_trades,
    'trades_kept', v_trades_kept);
end;
$$;

revoke all on function public.prepare_account_deletion(uuid) from public, anon, authenticated;

create or replace function public.run_retention_purge(p_batch integer default 5000)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_batch    integer := least(greatest(coalesce(p_batch, 5000), 1), 50000);
  v_messages integer;
  v_trades   integer;
  v_pending  integer;
  v_reports  integer;
  v_holds    integer;
  v_removed  integer;
  v_events   integer;
  v_scans    integer;
  v_deletions integer;
  v_closed   integer;
  v_failures integer;
begin
  if pinhunt_private.is_client_request() then
    raise exception 'Service role only' using errcode = '42501';
  end if;
  -- Messages from deleted accounts, 90 days on.
  update conversation_messages
     set body = 'Message deleted',
         message_type = 'text',
         pin_ids = '[]'::jsonb,
         for_trade_pin_ids = '[]'::jsonb,
         photo_urls = '[]'::jsonb,
         text_cleared_at = now()
   where id in (
     select id from conversation_messages
      where sender_deleted_at < now() - interval '90 days'
        and text_cleared_at is null
        and sender_id is null
        and removed_at is null
      limit v_batch);
  get diagnostics v_messages = row_count;

  -- Messages a moderator removed are evidence: 12 months on.
  update conversation_messages
     set body = 'Message deleted',
         message_type = 'text',
         pin_ids = '[]'::jsonb,
         for_trade_pin_ids = '[]'::jsonb,
         photo_urls = '[]'::jsonb,
         text_cleared_at = now()
   where id in (
     select id from conversation_messages
      where sender_deleted_at < now() - interval '12 months'
        and text_cleared_at is null
        and sender_id is null
        and removed_at is not null
      limit v_batch);
  get diagnostics v_removed = row_count;

  -- Moderation records of those messages, 12 months on.
  delete from message_moderation_events
   where id in (
     select e.id from message_moderation_events e
       join conversation_messages m on m.id = e.message_id
      where m.sender_id is null
        and m.sender_deleted_at < now() - interval '12 months'
      limit v_batch);
  get diagnostics v_events = row_count;

  -- A waiting proposal whose collector's account went mid-deletion (made
  -- after prepare_account_deletion): removed at once, like every other
  -- waiting proposal. Counted with trades_removed.
  delete from trades
   where id in (
     select id from trades
      where status = 'pending' and (initiator_id is null or recipient_id is null)
      limit v_batch);
  get diagnostics v_pending = row_count;
  -- Trade messages on kept trades (only made mid-deletion; prepare removes
  -- the rest).
  delete from trade_messages
   where id in (
     select tm.id from trade_messages tm join trades t on t.id = tm.trade_id
      where t.initiator_id is null or t.recipient_id is null
      limit v_batch);

  -- Minimal trade records, 12 months on.
  delete from trades
   where id in (
     select id from trades
      where counterparty_deleted_at < now() - interval '12 months'
        and (initiator_id is null or recipient_id is null)
      limit v_batch);
  get diagnostics v_trades = row_count;
  v_trades := v_trades + v_pending;

  -- Reports involving a deleted account, 12 months on.
  delete from user_reports
   where id in (
     select id from user_reports
      where account_deleted_at < now() - interval '12 months'
        and (reporter_id is null or reported_user_id is null)
      limit v_batch);
  get diagnostics v_reports = row_count;

  -- Expired holds.
  delete from moderation_holds
   where id in (select id from moderation_holds where expires_at <= now() limit v_batch);
  get diagnostics v_holds = row_count;

  -- Scan and photo clean-up records (contributor_ai_usage, 047), 90 days on.
  -- Usage caps and repeat-request reuse look back 24 hours only.
  delete from contributor_ai_usage
   where id in (
     select id from contributor_ai_usage
      where created_at < now() - interval '90 days'
      limit v_batch);
  get diagnostics v_scans = row_count;

  -- Finished account deletion records (051), 24 months on. Started or
  -- failed ones stay until resolved.
  delete from account_deletions
   where id in (
     select id from account_deletions
      where status = 'completed'
        and coalesce(completed_at, requested_at) < now() - interval '24 months'
      limit v_batch);
  get diagnostics v_deletions = row_count;

  -- Closed reports (130), 12 months after closure.
  delete from report_archive
   where id in (
     select id from report_archive
      where closed_at < now() - interval '12 months'
      limit v_batch);
  get diagnostics v_closed = row_count;

  -- Reports the archive couldn't keep since the last run (130).
  -- Read and reset under a row lock, so a failure counted in between isn't lost.
  select n into v_failures from pinhunt_private.report_archive_failures where id = true for update;
  update pinhunt_private.report_archive_failures set n = 0 where id = true;

  return jsonb_build_object(
    'messages_cleared', v_messages,
    'removed_messages_cleared', v_removed,
    'moderation_events_removed', v_events,
    'trades_removed', v_trades,
    'reports_removed', v_reports,
    'holds_removed', v_holds,
    'scan_records_removed', v_scans,
    'deletion_records_removed', v_deletions,
    'closed_reports_removed', v_closed,
    'archive_failures', coalesce(v_failures, 0));
end;
$$;

revoke all on function public.run_retention_purge(integer) from public, anon, authenticated;
grant execute on function public.run_retention_purge(integer) to service_role;

-- ── 5. Report archive: the deletion clock only when a collector is gone ──────
create or replace function pinhunt_private.archive_report()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_kind     text;
  v_target   uuid;
  v_reported uuid;
  v_outcome  text;
  v_closer   uuid := auth.uid();
  v_deleted_at timestamptz;
  v_closed_at  timestamptz := now();
begin
  if tg_table_name = 'user_reports' then
    -- The deletion clock counts only once a collector's account is gone.
    if old.reporter_id is null or old.reported_user_id is null then
      v_deleted_at := old.account_deleted_at;  -- only user_reports has it (128)
    end if;
    -- Being purged at the end of its 12 months (128), not closed: don't
    -- keep it again. Decided from the row, so nothing a caller sets can
    -- skip the archive.
    if v_deleted_at < now() - interval '12 months' then
      return old;
    end if;
    -- A report about a deleted account keeps the deletion clock: 12 months
    -- from the deletion. Every other report: 12 months from closing.
    if old.reported_user_id is null then
      v_closed_at := least(now(), coalesce(v_deleted_at, now()));
    end if;
  end if;

  if tg_table_name = 'post_reports' then
    v_kind := 'post'; v_target := old.post_id; v_reported := old.author_id;
    v_outcome := case when not exists (select 1 from community_posts where id = old.post_id) then 'content_removed' end;
  elsif tg_table_name = 'comment_reports' then
    v_kind := 'comment'; v_target := old.comment_id; v_reported := old.author_id;
    v_outcome := case when not exists (select 1 from post_comments where id = old.comment_id) then 'content_removed' end;
  else
    v_kind := case when old.message_id is null then 'user' else 'message' end;
    v_target := old.message_id; v_reported := old.reported_user_id;
    v_outcome := case when old.message_id is not null
                       and not exists (select 1 from conversation_messages where id = old.message_id)
                      then 'content_removed' end;
  end if;

  if old.reporter_id is not null and not exists (select 1 from profiles where id = old.reporter_id) then
    v_outcome := coalesce(v_outcome, 'reporter_deleted');
  end if;

  -- Never let archiving block a deletion: profiles being deleted in the same
  -- statement can't be referenced.
  begin
    insert into report_archive (source_id, kind, target_id, reported_user_id, reporter_id, reason,
                                reported_at, closed_at, closed_by, outcome)
    values (old.id, v_kind, v_target,
            (select id from profiles where id = v_reported),
            (select id from profiles where id = old.reporter_id),
            left(old.reason, 500), old.created_at,
            v_closed_at,
            (select id from profiles where id = v_closer),
            coalesce(v_outcome, 'dismissed'));
  exception when others then
    -- Counted, so the daily purge logs it (archive_failures).
    update pinhunt_private.report_archive_failures set n = n + 1, last_at = now() where id;
    raise warning 'report_archive: could not keep report % (%)', old.id, sqlstate;
  end;
  return old;
end;
$$;
revoke all on function pinhunt_private.archive_report() from public, anon, authenticated;

commit;

-- ============================================================
-- Rollback (staging): re-run, from the applied migrations, the
-- guard_conversation_message_retention, apply_moderation_holds (with its
-- profiles trigger), trades_party_removed, user_reports_party_removed,
-- guard_trade_retention, guard_report_retention and prepare_account_deletion
-- sections of 128, and the run_retention_purge and archive_report sections
-- of 130; then
-- drop trigger if exists pinhunt_apply_moderation_holds on auth.users;
-- drop function if exists pinhunt_private.is_client_request();
-- ============================================================
