-- ============================================================
-- Migration 128: what is kept after an account is deleted, and for how long
-- (#1158 messages, #1159 moderation records, #1160 trades)
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor, run
-- supabase/verify/128_verify.sql there, then:
--   notify pgrst, 'reload schema';
-- Production is a separate approval.
--
-- Decided 11 Dec 2026 (launch legal review, decisions 2 and 3):
--
--   1. Messages (#1158). Messages a deleted account sent stay with the other
--      collector for 90 days, then their text is replaced with "Message
--      deleted". conversation_messages.sender_deleted_at starts the clock;
--      text_cleared_at marks the replacement. Messages already without a
--      sender (accounts deleted before this migration) start their 90 days
--      when this is applied.
--
--   2. Moderation records (#1159). Reports, and suspensions and under-18
--      closures, are kept for 12 months after either account is deleted.
--        - user_reports: reporter_id and reported_user_id become nullable,
--          set to NULL on deletion instead of deleting the report.
--          account_deleted_at is set when either collector deletes; the
--          report is removed 12 months later. Dismissing a report still
--          deletes it (unchanged).
--        - moderation_holds (new, service role only): when a suspended or
--          under-18-closed account is deleted, a hold keyed by a keyed hash
--          of the account's email address (never the address itself) is kept
--          for 12 months. A new account signing up with the same address in
--          that time is suspended or closed as under 18 again, once it has
--          confirmed that address (not at sign-up, so an unconfirmed address
--          reveals nothing). The new account's suspension reason is a fixed
--          "Carried over from a deleted account."; the original reason stays
--          in the hold, for admins only. The hold stores the kind, the
--          suspension reason and dates only.
--        - Messages a moderator removed (072 keeps their text as evidence)
--          keep it for 12 months after the sender's deletion instead of 90
--          days, then read "Message deleted" like the rest.
--        - message_moderation_events (072) for those messages are removed
--          12 months after the sender's deletion.
--      Holds match the trimmed, lower-cased address only: an alias (e.g.
--      name+x@) or an address changed before deleting won't match. A hold is
--      a deterrent, not a guarantee; moderators still review new reports.
--
--   3. Trades (#1160). The other collector keeps a minimal record of a trade
--      that had ended (completed, cancelled or rejected) for 12 months: the
--      pins (trade_items keeps each pin's id, PinHunt ID and title since
--      070), dates and outcome. Removed at deletion: the deleted collector's
--      id (set to NULL by the foreign key), the trade's messages, and every
--      other column of the trade not on a short keep-list (ids, status and
--      dates; see trade_keep_columns below), so free text or user ids in
--      columns older than our migrations are cleared too. counterparty_deleted_at
--      starts the 12 months. Proposals still waiting are deleted, as before,
--      and an open trade still blocks deletion (059).
--
--   4. run_retention_purge() (service role only) applies the periods above
--      in batches and returns counts. The API calls it daily when
--      RETENTION_PURGE_ENABLED=true; it can also be run by hand in the SQL
--      editor: select public.run_retention_purge();
--
-- prepare_account_deletion (059) is replaced: everything it did before stays,
-- with the trade and moderation steps above.
--
-- Rollback at the bottom.
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
  if to_regprocedure('public.prepare_account_deletion(uuid)') is null
     or to_regclass('public.user_reports') is null
     or to_regclass('public.user_suspensions') is null then
    raise exception 'Migrations 050/051/059 are not applied. Nothing was changed.';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public'
                  and table_name = 'conversation_messages' and column_name = 'removed_at') then
    raise exception 'Migration 072 is not applied. Nothing was changed.';
  end if;
  if to_regclass('public.message_moderation_events') is null then
    raise exception 'Migration 072 is not applied (message_moderation_events). Nothing was changed.';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public'
                  and table_name = 'trade_items' and column_name = 'pin_id') then
    raise exception 'Migration 070 is not applied. Nothing was changed.';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public'
                  and table_name = 'profiles' and column_name = 'age_declined_at') then
    raise exception 'Migration 073 is not applied. Nothing was changed.';
  end if;
end $$;

begin;

-- ── 0. Who is calling ────────────────────────────────────────────────────────
-- A request from the app, signed in or not. Account deletion, the purge and
-- the foreign keys run without one (service role, database owner).
create schema if not exists pinhunt_private;
revoke all on schema pinhunt_private from public, anon, authenticated;
create or replace function pinhunt_private.is_client_request()
returns boolean language sql stable
set search_path = '' as $$
  select auth.uid() is not null
      or coalesce(nullif(current_setting('request.jwt.claims', true), '')::json->>'role', '') in ('anon', 'authenticated')
      or current_user in ('anon', 'authenticated')
$$;
revoke all on function pinhunt_private.is_client_request() from public, anon, authenticated;

-- ── 1. Messages ──────────────────────────────────────────────────────────────

alter table public.conversation_messages
  add column if not exists sender_deleted_at timestamptz,
  add column if not exists text_cleared_at   timestamptz;

create index if not exists conversation_messages_sender_deleted_idx
  on public.conversation_messages (sender_deleted_at)
  where sender_deleted_at is not null and text_cleared_at is null;

-- Only account deletion and the purge (no signed-in user) set these.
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

-- Accounts deleted before this migration: their 90 days start now.
update public.conversation_messages
   set sender_deleted_at = now()
 where sender_id is null and sender_deleted_at is null;

-- ── 2. Reports ───────────────────────────────────────────────────────────────

do $$
declare
  t record;
  c record;
begin
  for t in
    select * from (values
      ('reporter_id',      'user_reports_reporter_id_fkey'),
      ('reported_user_id', 'user_reports_reported_user_id_fkey')
    ) as v(col, fk)
  loop
    for c in
      select con.conname
        from pg_constraint con
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
       where con.conrelid = 'public.user_reports'::regclass
         and con.contype = 'f' and array_length(con.conkey, 1) = 1 and a.attname = t.col
    loop
      execute format('alter table public.user_reports drop constraint %I', c.conname);
    end loop;
    execute format('alter table public.user_reports alter column %I drop not null', t.col);
    execute format(
      'alter table public.user_reports add constraint %I foreign key (%I) references public.profiles(id) on delete set null',
      t.fk, t.col);
  end loop;
end $$;

alter table public.user_reports add column if not exists account_deleted_at timestamptz;
create index if not exists user_reports_account_deleted_idx
  on public.user_reports (account_deleted_at) where account_deleted_at is not null;

-- ── 3. Moderation holds ──────────────────────────────────────────────────────

create schema if not exists pinhunt_private;
revoke all on schema pinhunt_private from public, anon, authenticated;

-- A random key, made here and never returned, so the stored hashes can't be
-- matched against a list of known addresses without it.
create table if not exists pinhunt_private.moderation_hold_key (
  id   boolean primary key default true check (id),
  key  text    not null default (gen_random_uuid()::text || gen_random_uuid()::text)
);
insert into pinhunt_private.moderation_hold_key (id) values (true) on conflict (id) do nothing;
revoke all on pinhunt_private.moderation_hold_key from public, anon, authenticated;

-- HMAC-SHA256 (RFC 2104) on the built-in sha256(), so holds don't depend on
-- where pgcrypto is installed. Checked against RFC 4231 in 128_verify.
create or replace function pinhunt_private.hmac_sha256(p_key bytea, p_msg bytea)
returns bytea language plpgsql immutable
set search_path = '' as $$
declare
  k  bytea := p_key;
  ki bytea;
  ko bytea;
  n  integer;
begin
  if pg_catalog.length(k) > 64 then
    k := pg_catalog.sha256(k);
  end if;
  k := k || pg_catalog.decode(pg_catalog.repeat('00', 64 - pg_catalog.length(k)), 'hex');
  ki := k;
  ko := k;
  for n in 0..63 loop
    ki := pg_catalog.set_byte(ki, n, pg_catalog.get_byte(k, n) # 54);  -- 0x36
    ko := pg_catalog.set_byte(ko, n, pg_catalog.get_byte(k, n) # 92);  -- 0x5c
  end loop;
  return pg_catalog.sha256(ko || pg_catalog.sha256(ki || p_msg));
end;
$$;
revoke all on function pinhunt_private.hmac_sha256(bytea, bytea) from public, anon, authenticated;

create or replace function pinhunt_private.moderation_email_hash(p_email text)
returns text language sql stable security definer
set search_path = '' as $$
  select case when nullif(btrim(coalesce(p_email, '')), '') is null then null
              else encode(pinhunt_private.hmac_sha256(convert_to(k.key, 'UTF8'),
                                                       convert_to(lower(btrim(p_email)), 'UTF8')), 'hex') end
    from pinhunt_private.moderation_hold_key k
$$;
revoke all on function pinhunt_private.moderation_email_hash(text) from public, anon, authenticated;

create table if not exists public.moderation_holds (
  id                  uuid        primary key default gen_random_uuid(),
  email_hash          text        not null check (char_length(email_hash) = 64),
  kind                text        not null check (kind in ('suspension', 'under_18')),
  reason              text        check (reason is null or char_length(reason) <= 500),
  held_since          timestamptz not null,
  account_deleted_at  timestamptz not null default now(),
  expires_at          timestamptz not null,
  unique (email_hash, kind)
);
create index if not exists moderation_holds_expires_idx on public.moderation_holds (expires_at);
alter table public.moderation_holds enable row level security;
-- No policies: only the service role and the functions here read or write.
revoke all on public.moderation_holds from public, anon, authenticated;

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

-- ── 4. Trades ────────────────────────────────────────────────────────────────

do $$
declare
  t record;
  c record;
begin
  for t in
    select * from (values
      ('initiator_id', 'trades_initiator_id_fkey'),
      ('recipient_id', 'trades_recipient_id_fkey')
    ) as v(col, fk)
  loop
    for c in
      select con.conname
        from pg_constraint con
        join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
       where con.conrelid = 'public.trades'::regclass
         and con.contype = 'f' and array_length(con.conkey, 1) = 1 and a.attname = t.col
    loop
      execute format('alter table public.trades drop constraint %I', c.conname);
    end loop;
    execute format('alter table public.trades alter column %I drop not null', t.col);
    execute format(
      'alter table public.trades add constraint %I foreign key (%I) references auth.users(id) on delete set null',
      t.fk, t.col);
  end loop;
end $$;

alter table public.trades add column if not exists counterparty_deleted_at timestamptz;
create index if not exists trades_counterparty_deleted_idx
  on public.trades (counterparty_deleted_at) where counterparty_deleted_at is not null;

-- What a kept trade keeps (#1160): ids, status and dates. Everything else
-- nullable is cleared when one collector deletes their account.
create or replace function pinhunt_private.trade_keep_columns()
returns text[] language sql immutable
set search_path = pg_catalog as $$
  select array[
    'id', 'initiator_id', 'recipient_id', 'status', 'created_at', 'updated_at',
    'initiator_posted_at', 'recipient_posted_at', 'initiator_received_at', 'recipient_received_at',
    'problem_reported_at', 'problem_resolved_at', 'items_version', 'counterparty_deleted_at']::text[]
$$;
revoke all on function pinhunt_private.trade_keep_columns() from public, anon, authenticated;

-- ── 4b. Clocks follow the actual removal ─────────────────────────────────────
-- prepare_account_deletion starts the clocks before the auth account goes.
-- These triggers also start them when the foreign key clears a collector's
-- id, so a trade or report created between the two is covered too. The purge
-- only removes rows whose collector's id is actually gone, so a deletion that
-- stops before the account is removed never leads to a purge. Only a null
-- party with its clock set is allowed (checks below).

-- The trade columns to clear: nullable and not on the keep-list. pg_attribute,
-- so the answer doesn't depend on the caller's column privileges.
create or replace function pinhunt_private.trade_clear_patch()
returns jsonb language sql stable
set search_path = pg_catalog as $$
  select coalesce(jsonb_object_agg(a.attname, null), '{}'::jsonb)
    from pg_attribute a
   where a.attrelid = 'public.trades'::regclass and a.attnum > 0
     and not a.attisdropped and not a.attnotnull
     and a.attname <> all (pinhunt_private.trade_keep_columns())
$$;
revoke all on function pinhunt_private.trade_clear_patch() from public, anon, authenticated;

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

-- A missing collector only once their deletion has started the clock. Every
-- row today has both ids (they were NOT NULL), so these validate at once.
alter table public.trades drop constraint if exists trades_parties_present;
alter table public.trades add constraint trades_parties_present
  check ((initiator_id is not null and recipient_id is not null) or counterparty_deleted_at is not null);
alter table public.user_reports drop constraint if exists user_reports_parties_present;
alter table public.user_reports add constraint user_reports_parties_present
  check ((reporter_id is not null and reported_user_id is not null) or account_deleted_at is not null);

-- Signed-in collectors can't start, move or clear these clocks, and can't
-- remove a collector from a trade or report. Only account deletion (the
-- service role and the foreign key, no signed-in user) does.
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

-- ── 5. prepare_account_deletion ──────────────────────────────────────────────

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

-- ── 6. The purge ─────────────────────────────────────────────────────────────

-- Applies the periods above, at most p_batch rows per kind per call, so a
-- backlog is worked through over several runs. Returns counts only.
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
  v_reports  integer;
  v_holds    integer;
  v_removed  integer;
  v_events   integer;
  v_pending  integer;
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

  return jsonb_build_object(
    'messages_cleared', v_messages,
    'removed_messages_cleared', v_removed,
    'moderation_events_removed', v_events,
    'trades_removed', v_trades,
    'reports_removed', v_reports,
    'holds_removed', v_holds);
end;
$$;

revoke all on function public.run_retention_purge(integer) from public, anon, authenticated;
grant execute on function public.run_retention_purge(integer) to service_role;

commit;

-- ============================================================
-- Rollback (staging). Reports and trades kept since this was applied would
-- block restoring NOT NULL: delete them first (they belong to deleted
-- accounts), then:
-- begin;
-- drop function if exists public.run_retention_purge(integer);
-- -- Re-run the prepare_account_deletion section of 059.
-- delete from public.trades where initiator_id is null or recipient_id is null;
-- alter table public.trades drop constraint if exists trades_initiator_id_fkey,
--   drop constraint if exists trades_recipient_id_fkey;
-- alter table public.trades alter column initiator_id set not null, alter column recipient_id set not null;
-- alter table public.trades add constraint trades_initiator_id_fkey foreign key (initiator_id) references auth.users(id) on delete cascade,
--   add constraint trades_recipient_id_fkey foreign key (recipient_id) references auth.users(id) on delete cascade;
-- drop trigger if exists guard_trade_retention_trigger on public.trades;
-- drop function if exists public.guard_trade_retention();
-- drop trigger if exists trades_party_removed_trigger on public.trades;
-- drop function if exists public.trades_party_removed();
-- drop function if exists pinhunt_private.trade_clear_patch();
-- drop function if exists pinhunt_private.hmac_sha256(bytea, bytea);
-- drop trigger if exists pinhunt_apply_moderation_holds on auth.users;
-- alter table public.trades drop constraint if exists trades_parties_present;
-- alter table public.trades drop column if exists counterparty_deleted_at;
-- drop function if exists pinhunt_private.apply_moderation_holds();
-- drop table if exists public.moderation_holds;
-- drop function if exists pinhunt_private.moderation_email_hash(text);
-- drop function if exists pinhunt_private.trade_keep_columns();
-- drop table if exists pinhunt_private.moderation_hold_key;
-- delete from public.user_reports where reporter_id is null or reported_user_id is null;
-- alter table public.user_reports drop constraint if exists user_reports_reporter_id_fkey,
--   drop constraint if exists user_reports_reported_user_id_fkey;
-- alter table public.user_reports alter column reporter_id set not null, alter column reported_user_id set not null;
-- alter table public.user_reports add constraint user_reports_reporter_id_fkey foreign key (reporter_id) references public.profiles(id) on delete cascade,
--   add constraint user_reports_reported_user_id_fkey foreign key (reported_user_id) references public.profiles(id) on delete cascade;
-- drop trigger if exists guard_report_retention_trigger on public.user_reports;
-- drop function if exists public.guard_report_retention();
-- drop trigger if exists user_reports_party_removed_trigger on public.user_reports;
-- drop function if exists public.user_reports_party_removed();
-- alter table public.user_reports drop constraint if exists user_reports_parties_present;
-- alter table public.user_reports drop column if exists account_deleted_at;
-- drop trigger if exists guard_conversation_message_retention_trigger on public.conversation_messages;
-- drop function if exists public.guard_conversation_message_retention();
-- alter table public.conversation_messages drop column if exists sender_deleted_at, drop column if exists text_cleared_at;
-- commit;
-- notify pgrst, 'reload schema';
-- ============================================================
