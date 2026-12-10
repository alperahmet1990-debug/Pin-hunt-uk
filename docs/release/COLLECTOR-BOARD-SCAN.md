# Collector board scan: apply runbook (#923)

Collectors scan a whole board of pins. The server side ships switched off
(`BOARD_SCAN_COLLECTOR_ENABLED` unset), so merging and deploying changes
nothing until the steps below are done. The app screens are a separate issue.

## What it does

| Route | What |
|---|---|
| `POST /api/scan/board` | Upload a board photo (`imageBase64`, `permission: { ownPhoto, processing, notThirdPartyCatalogue }`, all `true`). Matching runs in the background. |
| `GET /api/scan/board/:id` | The collector's own board and its pins. Another collector's board is a 404. |
| `POST /api/scan/board/:id/pins/:itemId/send` | "Send this photo": `{ pinId, consentGranted: true }`. Becomes a pending contributed photo in the existing review queue. |

- **No Pixian and no publishing.** Collector boards are never cleaned or
  approved. The pipeline refuses them, and migration 112 stops a collector
  board from ever having public display permission.
- **Sent photos are the crop as cut from the board** (not cleaned). Admins
  review them in Contributed Photos like any other.
- **Retention:** boards, board photos and crops are deleted 30 days after
  upload (an in-process sweep at start-up and every 6 hours). A crop that
  was sent in keeps its own copy with its contribution.

## Limits (from #921, 7 Dec 2026)

| Variable | Default | Meaning |
|---|---|---|
| `BOARD_SCAN_COLLECTOR_MAX_PINS` | 60 | Pins kept per board. |
| `BOARD_SCAN_COLLECTOR_MAX_USD` | 0.15 | AI spend per board. Matching stops at it; the remaining pins show "Not matched". |
| `BOARD_SCAN_COLLECTOR_USER_DAILY` | 3 | Boards per collector in 24 hours. |
| `BOARD_SCAN_COLLECTOR_DAILY_USD` | 10 | All collectors together in 24 hours. Boards allowed = this ÷ the per-board ceiling (66 by default). |
| `BOARD_SCAN_USD_PER_M_INPUT` / `_OUTPUT` | 0.20 / 1.20 | Token prices used for the ceiling. |

Both daily caps **fail closed**: if the boards can't be counted, no board is
started (503). They are enforced in the database: `reserve_collector_board_scan`
(migration 112) counts and stores the new board in one locked step, so
parallel uploads can't get past either cap. A cheap count also runs before the
photo is decoded, and uploads are limited to 6 a minute per collector (in
memory, per server process), so a collector at their limit can't keep the
server busy decoding photos. The daily photo cap (`CONTRIBUTOR_DAILY_PHOTOS`) applies to
"Send this photo" as it does to any contribution.

## Staging

1. Run `supabase/migrations/112_collector_board_scans.sql` in the staging
   SQL editor. Its guard stops on any other project. The three checks at the
   end should each return 1 row. The last one, for
   `reserve_collector_board_scan`, should show `security_definer = false`,
   `anon_can_execute = false`, `authenticated_can_execute = false` and
   `service_role_can_execute = true`.
2. Run `supabase/migrations/113_collector_board_scan_flag.sql` by hand in the
   SQL editor. It adds the `collector_board_scan` feature flag, admin-only.
   The app shows "Scan a whole board" only to accounts the flag covers, and
   the server (#924) lets only those accounts start a board or send a photo:
   anyone else gets a 404, as if the feature were off. Check with
   `select key, audience from feature_flags where key = 'collector_board_scan';`
   (expect `collector_board_scan, admin`). Without this row every board start
   is refused, so run it before step 3.
3. On the staging API (Render), set `BOARD_SCAN_COLLECTOR_ENABLED=true`.
   Leave the limits at their defaults unless you've decided otherwise.
   `BOARD_SCAN_ENABLED` is not needed for collectors.
4. Try it with an **admin** test account: upload a board, read it back, send
   one crop, and check it appears in Admin → Contributed Photos as pending.
   A 4th board in a day should be refused. A non-admin account should get a
   404 on `POST /api/scan/board`. Optional: start two uploads at once from an
   account with one board left; only one should be accepted.

   113 is applied after 114 and 115, so out of number order. That is fine:
   migrations here are hand-written SQL applied manually in the SQL editor,
   nothing runs them by number, and 113 doesn't depend on 114 or 115 (or they
   on it). Just make sure it has been run on each project before the app
   build that has the board-scan screens goes out.

## Production

Only after staging has been checked, and when the app screens are ready:

1. Run `supabase/verify/production-rollout/112_collector_board_scans.PRODUCTION.sql`
   in the production SQL editor (its guard refuses anything but production).
2. Run `supabase/verify/production-rollout/113_collector_board_scan_flag.PRODUCTION.sql`
   by hand in the production SQL editor (out of number order, as on staging).
3. Only then set `BOARD_SCAN_COLLECTOR_ENABLED=true` on `pinhunt-api-production`.
   Widen the flag's audience only when the rollout is agreed.

## Who can use it

Two switches, both needed: `BOARD_SCAN_COLLECTOR_ENABLED` on the server (off:
every route is a 404 for everyone), and the `collector_board_scan` flag
(113). `POST /scan/board` and the send-crop route check the flag for the
caller on the server, with the same rule as the database's
`can_access_feature()` (admin, contributor or public audience). An account
it doesn't cover gets a 404; if the check itself fails, a 503 (never let
through). Reading your own board (`GET /scan/board/:id`) isn't gated by the
flag, so boards started before a change of audience can still be opened.

## Rollback

- Switch off: unset `BOARD_SCAN_COLLECTOR_ENABLED` (every route returns
  404). The 30-day sweep keeps running, so existing boards still go on time.
- Database: the rollback SQL is in the header of migration 112 (drops the
  function, the check and the index). Only this feature's API route calls
  the function; with it gone, uploads fail closed (503).
