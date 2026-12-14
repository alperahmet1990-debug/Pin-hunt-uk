-- ============================================================
-- Migration 130: closed reports are kept for 12 months (launch legal review,
-- moderation records; follows 128 and 129)
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor, run
-- supabase/verify/130_verify.sql there, then:
--   notify pgrst, 'reload schema';
-- Production is a separate approval.
--
-- Decided 11 Dec 2026: reports are kept for 12 months after they are closed,
-- so moderators can act consistently on repeat behaviour.
--
-- How: admins close a report by deleting it, as every app build does today
-- (post_reports 013, comment_reports 015, user_reports 050). A trigger now
-- copies each report into report_archive just before it is deleted, with:
--   kind          post, comment, user (a profile) or message
--   target_id     the post, comment or message id (no foreign key: it may
--                 be gone)
--   reported_user_id  the post or comment author, or the reported user
--   reporter_id, reason, reported_at
--   closed_at, closed_by (who deleted it: an admin, or the author removing
--                 their own content)
--   outcome       dismissed        the content is still there
--                 content_removed  deleted along with its post, comment or
--                                  message
--                 reporter_deleted deleted along with the reporter's account
-- The live tables, their unique rules and every app build are unchanged, so
-- a collector can report the same thing again after a dismissal.
-- post_reports and comment_reports gain author_id, filled on insert (and
-- backfilled), so the archive knows whose content it was even after the
-- content is deleted. Neither table has an update policy (013, 015), so
-- clients can't change it afterwards.
--
-- report_archive: admins can read it; nobody can write it from the app.
-- author_id on post_reports and comment_reports: reporters can read their own
-- report rows (013, 015), so they can read author_id. It's the author of the
-- post or comment they reported, which they saw when reporting; the app
-- reads these rows with select('*'), so the column isn't hidden.
-- run_retention_purge() (128, 129) removes archived reports 12 months after
-- closure and returns closed_reports_removed. Reports that the purge itself
-- deletes (user reports 12 months after an account deletion, 128) are not
-- archived again; the trigger decides that from the report's own dates.
-- A user report closed while already counting down after an account
-- deletion keeps that clock (12 months from the deletion, not from closing).
-- If archiving ever fails, the delete still goes ahead (old builds dismiss by
-- deleting), and the purge returns archive_failures so the daily log shows it.
--
-- Rollback at the bottom.
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
  if to_regclass('public.post_reports') is null or to_regclass('public.comment_reports') is null
     or to_regclass('public.user_reports') is null then
    raise exception 'Migrations 013/015/050 are not applied. Nothing was changed.';
  end if;
  if to_regprocedure('public.run_retention_purge(integer)') is null then
    raise exception 'Migrations 128 and 129 are not applied. Nothing was changed.';
  end if;
  if to_regprocedure('public.guard_trade_retention()') is null then
    raise exception 'Migrations 128 and 129 are not applied. Nothing was changed.';
  end if;
end $$;

begin;

-- ── 1. Authors on post and comment reports ───────────────────────────────────
alter table public.post_reports
  add column if not exists author_id uuid references public.profiles(id) on delete set null;
alter table public.comment_reports
  add column if not exists author_id uuid references public.profiles(id) on delete set null;

update public.post_reports r set author_id = p.author_id
  from public.community_posts p where p.id = r.post_id and r.author_id is null and p.author_id is not null;
update public.comment_reports r set author_id = c.author_id
  from public.post_comments c where c.id = r.comment_id and r.author_id is null and c.author_id is not null;

create or replace function pinhunt_private.set_report_author()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  -- Set from the content, never from the client.
  if tg_table_name = 'post_reports' then
    select author_id into new.author_id from community_posts where id = new.post_id;
  else
    select author_id into new.author_id from post_comments where id = new.comment_id;
  end if;
  return new;
end;
$$;
revoke all on function pinhunt_private.set_report_author() from public, anon, authenticated;

drop trigger if exists post_reports_set_author on public.post_reports;
create trigger post_reports_set_author before insert on public.post_reports
  for each row execute function pinhunt_private.set_report_author();
drop trigger if exists comment_reports_set_author on public.comment_reports;
create trigger comment_reports_set_author before insert on public.comment_reports
  for each row execute function pinhunt_private.set_report_author();

-- ── 2. The archive ───────────────────────────────────────────────────────────
create table if not exists public.report_archive (
  -- The archive's own id. source_id is the live report's id, kept for
  -- reference only: a caller can't pick a value that stops a report being
  -- archived.
  id               uuid        primary key default gen_random_uuid(),
  source_id        uuid        not null,
  kind             text        not null check (kind in ('post', 'comment', 'user', 'message')),
  target_id        uuid,
  reported_user_id uuid        references public.profiles(id) on delete set null,
  reporter_id      uuid        references public.profiles(id) on delete set null,
  reason           text        check (reason is null or char_length(reason) <= 500),
  reported_at      timestamptz not null,
  closed_at        timestamptz not null default now(),
  closed_by        uuid        references public.profiles(id) on delete set null,
  outcome          text        not null check (outcome in ('dismissed', 'content_removed', 'reporter_deleted'))
);
create index if not exists report_archive_closed_at_idx on public.report_archive (closed_at);
create index if not exists report_archive_reported_user_idx on public.report_archive (reported_user_id)
  where reported_user_id is not null;

alter table public.report_archive enable row level security;
revoke all on public.report_archive from public, anon, authenticated;
grant select on public.report_archive to authenticated;
drop policy if exists "report_archive_select_admin" on public.report_archive;
create policy "report_archive_select_admin" on public.report_archive
  for select to authenticated using (is_admin());

-- Reports the archive couldn't keep, for the purge to report.
create table if not exists pinhunt_private.report_archive_failures (
  id      boolean     primary key default true check (id),
  n       integer     not null default 0,
  last_at timestamptz
);
insert into pinhunt_private.report_archive_failures (id) values (true) on conflict (id) do nothing;
revoke all on pinhunt_private.report_archive_failures from public, anon, authenticated;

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
begin
  -- A report about a deleted account that has reached the end of its 12
  -- months (128) is being purged, not closed: don't keep it again. Decided
  -- from the row, so nothing a caller sets can skip the archive.
  if tg_table_name = 'user_reports' then
    v_deleted_at := old.account_deleted_at;  -- only user_reports has it (128)
    if v_deleted_at < now() - interval '12 months' then
      return old;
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
            -- A report already counting down after an account deletion (128)
            -- keeps that clock: 12 months from the deletion, not from closing.
            least(now(), coalesce(v_deleted_at, now())),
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

drop trigger if exists post_reports_archive on public.post_reports;
create trigger post_reports_archive before delete on public.post_reports
  for each row execute function pinhunt_private.archive_report();
drop trigger if exists comment_reports_archive on public.comment_reports;
create trigger comment_reports_archive before delete on public.comment_reports
  for each row execute function pinhunt_private.archive_report();
drop trigger if exists user_reports_archive on public.user_reports;
create trigger user_reports_archive before delete on public.user_reports
  for each row execute function pinhunt_private.archive_report();

-- ── 3. Purge: closed reports 12 months after closure ─────────────────────────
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

commit;

-- ============================================================
-- Rollback (staging). Archived reports are lost.
-- begin;
-- Re-run the run_retention_purge section of 129.
-- drop trigger if exists post_reports_archive on public.post_reports;
-- drop trigger if exists comment_reports_archive on public.comment_reports;
-- drop trigger if exists user_reports_archive on public.user_reports;
-- drop function if exists pinhunt_private.archive_report();
-- drop table if exists pinhunt_private.report_archive_failures;
-- drop table if exists public.report_archive;
-- drop trigger if exists post_reports_set_author on public.post_reports;
-- drop trigger if exists comment_reports_set_author on public.comment_reports;
-- drop function if exists pinhunt_private.set_report_author();
-- alter table public.post_reports drop column if exists author_id;
-- alter table public.comment_reports drop column if exists author_id;
-- commit;
-- notify pgrst, 'reload schema';
-- ============================================================
