# Pin & Pop catalogue: import, sync and rollout

Pin & Pop (P&P) replaces the old seed + Collectible PinTrader catalogue. It
went live on **staging** on 11 Nov 2026. Production hasn't been touched: see
[Production rollout](#production-rollout-not-done).

Code:

| What | Where |
|---|---|
| Mapping, CSV parser, API client, DB writer | `scripts/lib/pinandpop.mjs` (+ `.d.mts`, tests in `pinandpop.test.mjs`) |
| Reset / CSV import / sync CLI | `scripts/import-pinandpop.mjs` (staging-guarded) |
| Server-side sync (App Creator only) | `src/routes/pinandpop-sync.ts` |
| Search indexes | `supabase/migrations/075_pinandpop_catalogue_search.sql` |
| Licence attribution in the app | `catalogue_sources.attribution_text`, shown on Pin Detail |

## Licence rules (Data & Image License Agreement v1.3)

- **Attribution, visible to collectors:** "Pin data provided by Pin & Pop (pinandpop.com)".
  It's stored in `catalogue_sources.attribution_text` and shown on Pin Detail.
- **Images are internal only.** `cover_image` is never shown to collectors
  and never copied into our storage. It's stored only as a `pin_images` row with
  `image_type = 'reference'`, `public_display_allowed = false`, `uploaded_by = null`.
  The 042 check constraint enforces that for `source = 'pin_and_pop'`, and RLS
  hides those rows from everyone but admins. `pins.image_url` stays null until a
  collector contributes a photo. If you need to show a pin, link to its P&P page
  (`pins.source_url`).
- **Scan comparison (decided 12 Nov 2026, all scans).** The scan's photo-comparison
  step may show OpenAI the P&P reference image of a candidate that has no public
  photo (`services/scanReferenceImages.ts`, read server-side with the service key).
  The URL is used only in that prompt. It is never returned to the app and never
  logged (`routes/scan-references.test.ts` checks the response). Needs
  `SUPABASE_SERVICE_ROLE_KEY` on the API server; without it the scan simply skips them.
- **Picture index (maintainer decision 20 Nov 2026, approved on #659; board scanning).** Each P&P reference
  picture may be described once as an image embedding (256 numbers; the picture
  can't be rebuilt from it) by Google Vertex AI, and the numbers kept in
  `pin_picture_index` (migration 085) so board matching can find pins that look
  like a crop. The picture is held in memory only while it's described; it is
  never stored. The index is service-role only and never returned to the app.
  Delete it with `drop table pin_picture_index` (see 085's rollback) if the
  licence ends or Pin & Pop asks.
- **No redistribution.** Nothing exports the dataset. Don't add bulk exports or
  public APIs that return it wholesale.
- **No paywall-only use.** Catalogue data must stay free to view.

## Identity

`pinhunt_id = PHUK-` + (10,000,000 + P&P id), e.g. P&P 1 → `PHUK-10000001`.

- Re-imports and syncs are idempotent upserts on `pinhunt_id`.
- No collision with ids from `next_pinhunt_id()`, which are far below 10,000,000.
- Zero-padded, so `order by pinhunt_id desc` gives the highest P&P id (that's how the sync finds where to resume).
- `pins.external_identifiers.pin_and_pop` and `pin_external_ids (source='pin_and_pop')` also hold the P&P id.

## Field mapping

| P&P | PinHunt |
|---|---|
| `name` | `pins.title` |
| `series` | `pins.collection` (`""` when none: the app shows "Uncategorised") |
| `series_url` slug | `pins.normalised_series = 'pin_and_pop \| <slug>'` and `pin_sets.normalised_series` (one set per series URL: two P&P sets share a name) |
| `origin` | `pins.origin`, `pins.retailer` |
| `edition` OE / LR / LE / LE n | `edition_type` Open Edition / Limited Release / Limited Edition, `limited_edition_size` n |
| `release_year` | `release_year` (null if not 4 digits) |
| `url` | `pins.source_url` |
| `cover_image` | reference-only `pin_images` row (see licence) |
| whole record | `pins.raw_import_data` |
| — | `brand = 'Disney'`, `verification_status = 'verified'`, `catalogue_status = 'active'`, `is_searchable = true`, `catalogue_source = 'pin_and_pop'` |

## Running it

All commands run from `artifacts/api-server`. They need `--env-file=.env.staging`
and refuse any project that isn't staging (`scripts/lib/staging-guard.mjs`).
**Never point them at `.env`: that file is production.**

```bash
# 1. Back up (JSON of every table, outside git): see "Backup" below.
# 2. Validate the CSV (writes nothing)
node --env-file=.env.staging scripts/import-pinandpop.mjs csv ~/Downloads/pins-2026-11-11-212426.csv
# 3. Remove the old catalogue (refuses once P&P pins exist)
node --env-file=.env.staging scripts/import-pinandpop.mjs reset-old --apply
# 4. Import (≈3 minutes for 116k pins)
node --env-file=.env.staging scripts/import-pinandpop.mjs csv ~/Downloads/pins-2026-11-11-212426.csv --apply
# 5. Catch up from the API
node --env-file=.env.staging scripts/import-pinandpop.mjs sync --apply
```

### Sync

The API only filters by `id_after` / `added_after`, so there are two kinds of sync:

- **Incremental (new pins):** `sync --apply`, or `POST /api/admin/catalogue/pinandpop/sync`
  (App Creator, body `{ "maxPages": 1–25 }`, 200 pins a page; call again while
  `complete` is false). It resumes from the highest stored P&P id. Run daily.
- **Full refresh (edits and removals):** `sync --full --apply` re-reads every pin
  (~585 requests, ~10 minutes). It upserts edits and **archives** pins the API no
  longer returns (`catalogue_status='archived'`, `is_searchable=false`). It never
  deletes them, because collectors may own them. If the API returns under 90% of
  stored pins, it refuses to archive anything. Run weekly. Without `--apply` it
  only reports.

Rate limit and retries (in `createPinAndPopClient`): one request a second (the
documented limit is 60/min, though the API advertises 120). It waits
`Retry-After` (else 60 s) on 429 and backs off exponentially on 5xx and network
errors, up to 5 retries. 401, 403 and 422 fail at once. The token never leaves the
server, and errors returned to the app never include Pin & Pop's response body.

`GET /api/admin/catalogue/pinandpop/status` shows the stored count, highest id and
whether a token is configured.

### Production sync (scheduled, Render Cron Jobs)

Production's catalogue is Pin & Pop since 14 Nov 2026. One Render **Cron Job**,
`pinandpop-sync-daily`, runs the production entry point,
`import-pinandpop-production.mjs`, from `main` once a day: new pins every day,
plus a full re-read on Sundays (maintainer decision, 15 Nov 2026). It is
dependency-free, so there is no install step.

- **Schedule:** `17 3 * * *` (03:17 UTC daily).
- **Build command:** `node --version`
- **Command:**
  `node artifacts/api-server/scripts/import-pinandpop-production.mjs sync --apply --unattended --full-on-sunday`

  **`--apply` is what makes it write.** Without it the job is a dry run: it
  re-reads the catalogue, logs `full refresh (dry run, nothing written)` or
  `dry run: nothing written`, and changes nothing. From 15 to 28 Nov 2026 the job
  ran `sync --full` without it, so production stayed at the 14 Nov import
  (116,671 pins) while Pin & Pop added about 950. Fixed on 28 Nov: the first real
  run wrote 949 new pins (117,620) and filled characters for 569 of them. After
  a run, check the `sync:` log line shows `"written"` above 0 when there were new
  pins, and no `"dryRun"`.

Every day it adds new pins and fills their characters (usually 1-2 API calls).
On Sundays (UTC) it then re-reads every pin, so edits land and removed pins are
archived: about 585 calls at one a second (around 10 minutes), within the
documented 60 a minute. If the new-pins step fails, the re-read doesn't run, and
the next day tries again. A full re-read can also be run by hand with
`sync --full` plus the apply flag.

Environment for the job. Secrets stay in Render; reuse the API service's values:
`PINHUNT_ENV=production`, `PRODUCTION_PROJECT_REF`, `STAGING_PROJECT_REF`,
`SUPABASE_URL` (production), `SUPABASE_SERVICE_ROLE_KEY` (production),
`PINANDPOP_API_TOKEN`, and `PINHUNT_UNATTENDED_CONFIRM` (= the production ref).

Safety:
- Every production guard still runs: settings, address, database marker, no
  staging marker.
- `--unattended` replaces the typed confirmation with
  `PINHUNT_UNATTENDED_CONFIRM` and is refused for anything but `sync`.
- The full refresh archives pins Pin & Pop removed, never deletes them, and
  archives nothing if the API returns under 90% of stored pins.
- The re-read writes only what changed (since 30 Nov 2026). A stored pin is
  rewritten only when what Pin & Pop says about it (`raw_import_data`)
  changed, and even then its photo (`image_url` / `needs_front_image`),
  visibility, verification and archive state stay as they are. Linked
  Collectible PinTrader photos and approved contributed photos survive every
  refresh, and a pin an admin archived or hid stays that way.
- Pins the re-read archives carry a `refresh_archived` key in
  `raw_import_data` (when, and the status and visibility they had). If Pin &
  Pop lists one again, the next re-read restores it to that state and removes
  the key. A pin archived any other way stays archived, including one
  archived with only `catalogue_status='archived'` (no `archived_at`): the
  re-read skips it, so it never gets the key. To keep a
  refresh-archived pin archived for good, remove the key from its
  `raw_import_data`. Pins archived before 30 Nov 2026 have no key, so they
  count as admin archives.
- Pin & Pop reference images are updated in place when their URL changes,
  never deleted and re-inserted. The picture index (085) cascades from
  `pin_images`, so before this change each Sunday re-read wiped the whole
  index and the server then re-described ~117k pictures. Now only changed
  pictures are re-described.
- Sets are updated only when their name, link or earliest year changes;
  memberships move only when a pin's series changes, and only away from its
  old Pin & Pop set. Memberships, external ids and reference images that an
  interrupted run left missing are re-added on the next run. A changed cover
  goes back to `approved`, the status new reference images get.

After a run, the job's **Logs** show `sync:` and `full refresh:` with counts.
The `production now:` / `production after:` counts are log-only: if the exact
count times out (every run 1-4 Dec 2026 failed on it, HTTP 500, until `pins`
was vacuumed) they show Postgres's estimate as `~n`, or `null` with a warning,
and the sync carries on. Repeated `~`/`null` counts mean `pins` needs
`vacuum analyze`. A
failed run shows a red **Failed** in the job's Events, and the next run tries
again.

Reading the counts: `fetched` is what Pin & Pop returned, `stored` what PinHunt
has, `written` what this run saved, and `noLongerReturned` the pins Pin & Pop no
longer lists (archived by the Sunday re-read, never deleted; nothing is archived
if that's over 10% of stored pins). Pin & Pop adds roughly 50–180 pins a day, so
daily is enough.

On the re-read, `written` counts new and changed pins only; `unchanged` is
the rest (usually nearly all of them), `setsUpdated`, `imagesAdded` and
`imagesUpdated` what else was written, `restored` pins an earlier re-read
archived that Pin & Pop lists again (brought back), and `archivedStillListed`
pins an admin archived that Pin & Pop still lists (left archived).

After new pins arrive:
- run `vacuum analyze pins;` in the production SQL editor now and then (the
  script reminds you), so catalogue search keeps choosing fast plans;
- their reference pictures need adding to the **picture index** (board-scan and
  bulk-matcher look-alikes): automatic with `PICTURE_INDEX_AUTO_RESUME=true` on
  `pinhunt-api-production` (a minute after each server start, then every 24
  hours), or **Continue building** on Admin → Board Scans → Picture index.

To test a job by hand: open it in Render and choose **Trigger Run**. Before the
first scheduled full refresh, a dry run from your Mac with the production
settings file shows what it would change:
`node scripts/import-pinandpop-production.mjs sync --full` (no `--apply`).

### Environment

| Var | Where | Notes |
|---|---|---|
| `PINANDPOP_API_TOKEN` | api-server only (`.env.staging` now; Render later) | Never in `artifacts/pinhunt`. |

### Backup

Before the reset, every PostgREST-visible table on staging was dumped to JSON:
`~/PinHunt-Private/staging/pinandpop-pre-reset-20261111-2149/` (60 tables plus
`_manifest.json`). Storage files weren't touched.

## Staging results (11 Nov 2026)

**Imported:** 116,502 pins from the CSV, plus 1 from the API (P&P 130584) = **116,503**.
12,987 sets, 112,432 set memberships, 116,503 external ids, 116,503 reference
images (0 public). The CSV import took 165 s. A second incremental sync wrote 0 pins.
A full-refresh dry run (584 requests, ~10 min, no 429s) got 116,500 pins back from the
API. So 3 pins from the CSV export are no longer in the API (removed or merged since the
export). Running `sync --full --apply` would archive them. Nothing was archived yet.

**Removed:** the old 3,160 pins (2,977 CTP, 182 trusted test, 1 import), 326
sets, and by cascade 5,287 CTP images, 2,918 memberships, 7,907 external ids,
~640 market rows and 194 character links. Also 34 test collection entries and
3 boards (decided: back up, then delete). There were no contributed photos
(`uploaded_by` was null on every image) and no trades. Auth users, profiles (5),
settings and the 1 pending submission were kept.

**Data quality (CSV):**

- 116,502 rows, all valid, ids unique, nothing skipped.
- 4,070 pins have no series. 644 more sit in P&P's catch-all "Unknown Series".
- 3,983 pins have no release year, 1,963 no edition, 584 no origin. 1,425 are LE with no size.
- 1,113 groups (2,494 pins) share a name within one set (e.g. "Chip" in Pin
  Trader's Delight). They have different ids and images, so they're kept as
  separate pins. Duplicate review will need the image.
- 2 set names belong to two different P&P series. Sets are keyed by series URL, so they stay separate.
- No character data, no SKU, no price.
- Only 6,171 pins are Disneyland Paris or Disney Store UK origin. Most are US or Asian parks.

## Characters (12 Nov 2026)

P&P has no character field. `scripts/lib/pinandpop-characters.mjs` finds characters in
the **pin's name** by whole-word match against a curated list:
- ~350 characters with aliases ("Pooh" → Winnie the Pooh).
- Pairs: "Chip & Dale", "Jack and Sally" and others.
- Context rules: Chip vs Chip Potts, Sally vs Sally Carrera.
- Blocked phrases: events, programmes and artists ("Hidden Mickey", "Sleepy Hollow",
  "Eric Robison").

Everyday words ("Joy", "Boo", "Flower", "Eve") are left out. Set names are never used:
in review, set-name matches were wrong about half the time ("Hercules Character Vases:
The Muses").

- **Result on staging:** 77,402 of 116,503 pins (66.4%) have `main_character` /
  `all_characters` ("A, B"), with `character_confidence='name'` and
  `character_review_status='auto_matched'`. 346 distinct characters.
- **Review:** name matches in an 80-pin sample were all right apart from missed
  second characters, which are now fixed with pairs.
- **What it changed:** the scan's character search for "Stitch" went from 0 pins to
  120. "Missing info" went from 116,503 to 44,346. The contributor screen's character
  filter has 347 choices.
- **Re-running:** `node --env-file=.env.staging scripts/import-pinandpop.mjs characters [--apply]`.
  It only touches pins that are blank or `auto_matched`, so people's edits are kept, and
  re-running after improving the list updates the automatic ones. The incremental sync
  fills characters for the pins it adds.
- **After a bulk run, `vacuum analyze pins;`** in the SQL editor. Until it ran, word
  searches slowed from ~0.3 s to ~1–1.6 s. After it (12 Nov): word searches 0.1–0.14 s,
  a page of "mickey" with its total (16,128) 0.27 s, the scan's character search
  for Stitch 0.13 s, and 3 scan searches in parallel 0.32 s.

## Core functionality on staging (11 Nov 2026)

Measured with the app's anon key unless noted. API tests: 1,145 of 1,145 pass.
App tests: every suite passes except two scan suites (26 tests). Those fail with
"Element type is invalid" because `components/scan/` has both `ScanResult.tsx`
and `scanResult.ts`, which clash on macOS. This branch doesn't touch scan files.
Under full parallel load six other suites time out, and all of them pass when run alone.

| Area | Result |
|---|---|
| Pin detail (`getPinById`) | OK, ~45 ms. No image (by licence), attribution line shown. |
| Sets (`getPinsBySeries`, `getSetSummaries([name])`) | OK, 60–500 ms. **Fixed here:** `getSetSummaries()` returned only the first 1,000 of 12,987 sets, so set totals vanished for most sets. Callers now pass the set names they need. Add Pin uses the new `getAllSetNames()`. |
| Collections / ISO / For Trade | No schema changes. `user_pins` and boards key on `pins.id` / `pinhunt_id`, both present. Not exercised with a signed-in user (needs a test login). |
| Search | Before: 0.7–2.3 s, and "Stitch" timed out (anon 3 s limit). After 075 + 076: "Stitch" 115 ms, "Haunted Mansion" 97 ms, no hits 49 ms, a "mickey" page with its 16,018 total 280–435 ms. Results match the old query exactly. |
| Scan candidate search | After 075 + 076: character search 57 ms, 3 parallel word searches 250 ms in total (was ~2 s). The character search finds 0 because P&P has no characters. |
| Scanning | Candidate search is fast now (see above). The character search finds nothing (P&P has no character data). Visual verification now compares against P&P reference images server-side (never returned to the app). |
| Browse Catalogue | Was **43 s** (downloaded all 116k rows). **Now paged on the server** (`getCatalogueBrowsePage` + `utils/catalogueBrowsePager.ts`). Opening takes ~0.6 s warm; the first open in a fresh session takes up to 2 s while the connection is set up. Searches open in 0.2–0.4 s, a set in 80 ms, a year or edition in under 0.3 s, and each further page 0.1–0.25 s. Search, set, year and edition run on the server (search uses 076). A page never ends mid-set, so set counts and Select all stay right. Uncategorised (4,070) comes last. A typed 4-digit year acts as the year filter. The Set filter loads its 12,985 names when opened (~1.3 s). |
| Valuations | Unchanged code path (eBay by title). Old market rows were removed with the old pins. P&P has no prices. |
| Trading | No trades existed. Trades reference `pins.id` / `user_pins`, so no change is needed. |
| Contributions | Workflow unchanged. P&P reference rows have `uploaded_by = null`, so they stay out of the contribution queue (042). |
| Licence | 0 P&P images visible to collectors (RLS checked with the anon key). Attribution text is in place. |

## Known issues / next steps

1. **Search: fixed on staging with 075 + 076** (both applied 11 Nov 2026). 075 alone
   didn't help collectors: RLS on `pins` stops Postgres using the trigram indexes for
   `ilike`, which isn't leakproof. 076 adds `search_catalogue_pins()`, which
   `searchPins` / `searchPinsPage` call for text and character matching. It applies
   the pins RLS visibility rule itself, once per call. Without 076 the app falls back
   to the table query.
2. **Contributor photo coverage: paged with migration 077** (applied on staging
   12 Nov 2026). Browse Catalogue and photo gaps look up only the pins they show
   (240 pins: 98 ms; 3,000 owned pins: 213 ms). Help Build the Catalogue filters,
   counts and pages in the database:

   | View | Time |
   |---|---|
   | A page, no filters | 1.3 s (1.7 s deep in the list) |
   | Filtered (needs photo / missing info) | 0.5–0.7 s |
   | Search, or a PHUK id | 0.3–0.5 s |
   | Year plus park, or one set | 0.16–0.19 s |
   | Header counts | 0.25 s |
   | Facet lists | 0.24–0.53 s (13k sets) |
   | Set totals | 0.15 s |

   The unfiltered pages sort all 116k rows each time; that's acceptable for this beta
   screen, but it's the first thing to tune if it's used widely. The old path wasn't
   measured: it only answers a signed-in contributor.

   **Data quality this exposed:** every P&P pin counts as "needs photo" (P&P images
   aren't public) and as "missing info" (P&P has no character data). So those two
   filters cover the whole catalogue until photos and characters are added.
3. **Scan accuracy:** decided: all scans may compare against P&P reference images
   (see Licence rules). Two lookups (pins, then `pin_images`) take ~0.3 s on staging;
   a single embedded join took ~1.3 s. Not yet tried with a real photo on staging.
4. The api-server `.env.staging` `SUPABASE_ANON_KEY` is rejected by staging
   ("Invalid API key"), so local `start:staging` auth checks fail. Copy the
   app's staging anon key into it. Check Render's value too.
5. Attribution is on Pin Detail only. Consider a line on Catalogue / search lists too.

## Production rollout (done 14–15 Nov 2026)

Production's catalogue has been Pin & Pop since 14 Nov 2026, and the daily sync
has written to it since 28 Nov (see Production sync above). The steps below are
kept as the record of how it was done.

1. **Back up production**: a JSON dump of every table (as above), plus the Supabase dashboard backup.
2. **Schema:** apply 075, 076 and 077 in order, each with a production guard in place of the staging one
   (e.g. `if exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then raise exception`).
   All three are additive (indexes; a search function; a private view and three
   coverage functions). Apply them before shipping the app build that uses them
   (without them the app falls back to slower paths). No other migration is needed: P&P uses
   existing columns and tables (042/037).
3. **Decide what happens to production's user data on old pins.** Unlike staging,
   real collections, boards, trades and contributed photos will reference the old
   catalogue. `reset-old` deletes collection entries and refuses nothing else, so
   **don't run it on production as-is**. Either remap old pins to P&P (by
   `external_identifiers.pin_and_pop`, which the 182 trusted pins already carry)
   or archive the old pins (`catalogue_status='archived'`, `is_searchable=false`)
   so owners still see them.
4. **Import:** the scripts are staging-only by design. For production, add a separate,
   explicitly approved entry point with its own guard, not a flag on these scripts.
5. **Server:** `PINANDPOP_API_TOKEN` on the production side, and the daily sync
   scheduled as the Render Cron Job `pinandpop-sync-daily` (see Production sync
   above; its command must include the apply flag).
6. **App:** ship the attribution and set-summary changes before or with the catalogue switch.
