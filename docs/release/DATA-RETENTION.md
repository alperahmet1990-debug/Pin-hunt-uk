# Data retention runbook

How long PinHunt keeps personal data, and how each period is applied. The
periods were decided by the maintainer on 11 Dec 2026 in the launch legal
review (items B1–B4; issues #1158–#1161). The privacy policy must match this
table. If a period changes, change the policy, the migration and this page
together.

| Data | Kept for | Applied by |
|---|---|---|
| Messages sent by a deleted account | 90 days after deletion, then "Message deleted" | Database purge (128) |
| Those messages a moderator had removed, and their moderation records | 12 months after deletion | Database purge (128) |
| Minimal trade record kept for the other collector | 12 months after deletion | Database purge (128) |
| Reports involving a deleted account | 12 months after deletion | Database purge (128) |
| Closed reports (dismissed, or closed with removed content) | 12 months after closure | Database purge (130) |
| Suspension and under-18 holds (hashed email only) | 12 months after deletion | Database purge (128) |
| Scan and photo clean-up records (`contributor_ai_usage`) | 90 days | Database purge (129) |
| Account deletion records (`account_deletions`) | 24 months after the deletion finished; started or failed ones stay until resolved | Database purge (129) |
| Server logs | 30 days | Hosting setting (below) |
| Support email | 24 months | Manual, quarterly (below) |

## 1. Database purge

`public.run_retention_purge(p_batch default 5000)` applies every database
period above. It can be re-run safely, works through at most `p_batch` rows
of each kind per call, and returns counts only, for example:

```json
{"messages_cleared": 0, "removed_messages_cleared": 0, "moderation_events_removed": 0,
 "trades_removed": 0, "reports_removed": 0, "holds_removed": 0,
 "scan_records_removed": 120, "deletion_records_removed": 0,
 "closed_reports_removed": 0, "archive_failures": 0}
```

`archive_failures` counts reports that were deleted but could not be copied
into the archive since the last run. It should always be 0; if it is not, check
the database logs for "report_archive: could not keep report".

Only the service role can run it.

**Scheduled (preferred).** The API server runs it once at start-up and then
daily when `RETENTION_PURGE_ENABLED=true` is set on the API service. It logs
one "Retention purge" line with the counts when something was removed, and
nothing otherwise. The flag is off by default. Turning it on deletes data, so
it is its own approval, separate from applying the migrations. Set it on
staging first and check a day's counts before production.

**Manual (fallback, quarterly).** In the Supabase SQL editor for the project:

```sql
select public.run_retention_purge();
```

Repeat until every count is 0. Record the date and counts in the release log.

**Before the first run on a project,** preview what it would remove with the
read-only queries in `supabase/verify/128_verify.sql`,
`supabase/verify/129_verify.sql` and `supabase/verify/130_verify.sql`.

## 2. Server logs (30 days)

Set on the hosting provider, not in code. For each API service (staging and
production), set the log retention to 30 days in the service's logging
settings. If the plan offers a fixed retention shorter than 30 days, that
also meets the policy. If logs are forwarded to another log store, set 30
days there too.

The API logs counts and error codes, not message text, email addresses or
photos. Keep it that way when adding logging.

Production settings change only with the maintainer's approval.

## 3. Support email (24 months)

Once a quarter, the person who runs the support mailbox:

1. Searches for messages older than 24 months, including Sent.
2. Deletes them, and empties the mailbox's deleted items.
3. Keeps nothing older in exports or forwarded copies.

If a message is needed for an open legal matter, it is kept until that ends
and noted in the release log, without the message's content.

## Checklist (quarterly)

- [ ] Purge flag on, or a manual purge run this quarter; counts recorded.
- [ ] Log retention still 30 days on each API service.
- [ ] Support mailbox cleared of messages older than 24 months.
- [ ] Privacy policy periods still match this page.
