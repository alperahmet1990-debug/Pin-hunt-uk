# Authorised seller images: daily incremental sync (design)

**Status:** designed, **not built**. Build it only after the first seller import is validated: probe, then staging import, then a pilot batch through the Bulk Image Matcher (`artifacts/api-server/scripts/SELLER-IMAGES.md`).

**Already in place, so the build needs no schema rework:**
- **Migration 090 (draft)** holds the per-seller sync switch and checkpoint, the listing lifecycle fields (`listed_at`, `listing_state`, `ended_at`), a gallery signature, and the free text pre-check fields (`catalogue_check`, `catalogue_candidates`).
- **The first import already fills these:**
  - `listed_at` (from eBay's `itemCreationDate`);
  - `images_signature` (sha1 of the ordered picture keys).
- **The eBay client takes the search options the sync needs:** `startedFrom` (→ `itemStartDate:[…..]`) and `sort: "newlyListed"`.

## Rights first

Each tick, a seller is synced only when **all** of these hold:

| Check | Where |
|---|---|
| Global kill switch `SELLER_SYNC_ENABLED=true` (default off, read every tick) | API server env |
| eBay keys configured | `EBAY_CLIENT_ID` / `EBAY_CLIENT_SECRET` |
| Seller `status = 'active'`, `revoked_at` null | `authorised_sellers` |
| Seller `sync_enabled = true` | `authorised_sellers` |
| **`ebay_api_storage_cleared = true`**, a human's recorded review of the eBay API License Agreement | `authorised_sellers` (+ `ebay_api_clearance_notes`) |
| Queueing into the matcher additionally needs `allow_public_display` and `allow_modification` | `assertEligible(…, "queue")` |

- **Without the eBay review there is no eBay sync at all.** Counting-only runs every day add nothing.
- **The incremental route that needs no review:** the seller drops new files or exports, and `import-files` is re-run. It is idempotent, so already-imported files are skipped.
- **New sellers are picked up automatically** once they are registered and both flags are set. No code changes are needed.

## Scheduling: reuse what exists

The repo has **no Supabase scheduler**: no `pg_cron`, `pg_net` or edge functions. The established pattern is an **in-process timer in the API server**, as `startDraftCleanup` does in `src/index.ts`: once at start-up, then on an interval.

The sync follows that pattern:
- **Timer:** hourly. A seller is due when `last_sync_finished_at` is over 23 h old.
- **Several instances:** a seller is **claimed** with a conditional update, the same DB-as-queue pattern as the bulk matcher:
  ```
  update authorised_sellers set last_sync_started_at = now()
   where id = $1 and (last_sync_started_at is null or last_sync_started_at < now() - interval '2 hours'
                      or last_sync_started_at <= coalesce(last_sync_finished_at, '-infinity'))
  ```
  Only one instance wins, and a crashed run is reclaimed after 2 h. No lock table is needed.
- **Optional alternative:** if a database-side schedule is preferred later, enable `pg_cron` + `pg_net` and have it POST to an admin endpoint that does the same thing. That is not needed for one daily job.

## Daily run (per seller)

1. **Window:** `from = (sync_checkpoint ?? now − 2 days) − 48 h overlap`.
2. **Search:** `sellers:{username}` + `itemStartDate:[from..]` + `sort=newlyListed`, 200 per page, until a page comes back short.
   - New listings per day should be a few dozen, so this is typically **1–2 calls**.
   - **Fallback** if the probe shows `itemStartDate` isn't honoured: `sort=newlyListed` alone, stopping at the first page whose oldest `listed_at` is before `from`. Same result, a few more calls.
3. **Deduplicate (free):**
   - listings: `unique (seller_id, source, external_id)`;
   - photos: `unique (seller_id, image_key)`, so the overlap window costs nothing.
   - At download: exact `sha256` and near-duplicate `dhash` (existing `keepPhoto`).
4. **Details:** `getItems` (20 per call) for new listings only: full gallery, description, item specifics, then attributes (`extractAttributes`).
5. **Text pre-check, no AI:**
   - Call `search_catalogue_pins(tokens, character)` (migration 076) with the pin name tokens and character.
   - Set `catalogue_check` from the candidates and whether each has an approved image (`isApprovedCatalogueImage`; hotlinked eBay images don't count):

   | Value | Meaning |
   |---|---|
   | `missing_image` | a strong candidate with no approved image |
   | `ambiguous` | several close candidates |
   | `has_image` | every strong candidate already has an approved image |
   | `possible_new_pin` | no candidate above the threshold, and not a multi-pin listing |
   | `not_a_pin` | lots, or non-pin categories |

6. **Store photos:** main photo only, and only for `missing_image`, `ambiguous` and `possible_new_pin`. `has_image` is skipped: recorded, not downloaded.
7. **Queue (optional, off by default):** up to `SELLER_SYNC_QUEUE_PER_DAY` (default 0, meaning queue by hand with `queue`) into one batch per seller per day.
   - Order: `missing_image` → `ambiguous` → `possible_new_pin`.
   - Queueing spends nothing: matching starts only when an App Creator opens the batch. The existing daily AI cap (`BULK_AI_DAILY_CALLS`, migration 087), Pixian caps and the "no publish without review" rule all still apply.
8. **Checkpoint:** after every step has finished for every listing in the window:
   - `sync_checkpoint = max(listed_at)`, `last_sync_status = 'ok'`;
   - otherwise `'partial'`, and the checkpoint stays put so the next run covers the same window again.

**New pins.** `possible_new_pin` listings show in `seller-images.mjs status`, which can export a CSV. Matcher items that end `unmatched` confirm them. Both feed the existing submission and research flow. No new screen.

## Weekly reconciliation (lightweight)

Once a week per seller (`last_reconciled_at` older than 7 days):
1. Re-list the seller's active listings, using summaries only: about 43 calls for 8,500 listings.
2. Compare each summary's `images_signature` with the stored one. Only changed listings get `getItems`.
   - If the probe shows summaries lack `additionalImages`, use `getItems` for all active listings instead: about 425 calls, still inside the cap below.
3. **Changed gallery:** new picture keys become `discovered` photos. Pictures gone from the listing become `removed`; the stored copy is kept unless the terms review says otherwise.
4. **Listings not seen** in the full re-list become `listing_state = 'ended'` with `ended_at`. If the eBay terms review makes deletion on end a condition, this is the hook for that purge.

## Limits and spend

| Limit | Default | Notes |
|---|---|---|
| eBay Browse quota | 5,000 calls/day per app | **Shared with valuation and "Check price"** |
| `SELLER_SYNC_MAX_CALLS_PER_DAY` | 200 | Across all sellers. Sellers are processed oldest-synced first. A seller cut off by the cap ends `partial` and resumes next tick |
| Per-run call budget | `createEbayClient({ maxCalls })` | Stops before exceeding it (`CallBudgetError`) |
| Photo downloads per seller per day | 200 | Only from `i.ebayimg.com`, ≤ 25 MB each |
| AI / Pixian | unchanged: none in the sync | Only when an admin opens a queued batch, inside the matcher's existing daily caps |

**Expected load:**
- **Daily:** about 2–5 eBay calls per seller.
- **Weekly:** about (active listings ÷ 200) calls per seller, plus `getItems` for changed listings.

## Failure recovery

- **Idempotent writes:** unique keys and upserts make re-running any window safe.
- **Checkpoint moves only forward, and only on a complete run.** The 48 h overlap also covers clock skew and eBay indexing delay.
- **HTTP errors:**
  - 401: refresh the token once. Still 401: `failed`, with the error; the seller is retried next day.
  - 429 or 5xx: back off (honour `Retry-After`), then `partial`.
  - A bad item: recorded on the photo or item `error`, and the run continues.
- **Permission change mid-run** (revoked, sync off, clearance removed): stop at the next listing with `last_sync_status = 'blocked'`. Nothing more is kept.
- **Crash:** the claim goes stale after 2 h and the next tick reclaims it.

## Logging

- **Run log:** one pino line per seller per run, with counts only (calls, new listings, photos stored, duplicates, catalogue-check buckets, status). No tokens, no seller contact details.
- **Per-seller state:** `last_sync_*` columns on `authorised_sellers`.
- **eBay calls:** each one is recorded in the existing `provider_usage` table (049) as `provider = 'ebay_seller_sync'`, `credits = 0`. That gives daily and monthly call totals alongside Soldgraph's, with no new table.

## Build estimate (after validation)

| Piece | Work |
|---|---|
| A small `services/sellerSync.ts` (claim, window, run, checkpoint) and its timer registration in `src/index.ts`, behind `SELLER_SYNC_ENABLED` | Server code |
| Reuse the existing logic | `walkListings`/`searchSeller`, `runDetails`, `keepPhoto`, `extractAttributes`, `assertEligible`, `runQueue`. These live in `scripts/lib/seller-images.mjs` today. When the sync is built, move them to `src/services/sellerImages/` as plain (type-strippable) TypeScript, so the server and the CLI share one copy. That is a file move, not a rewrite |
| A `catalogue_check` step using `search_catalogue_pins` | The only genuinely new logic |
| Tests with the same fakes as `seller-images.test.mjs` | Tests |
| Migration | None beyond 090, unless the run log needs history beyond `last_sync_*` |

## Verify on the probe before building

- Do search summaries include `itemCreationDate`? The probe lists `summaryFields`.
- Do they include `additionalImages`? The probe reports `summariesWithAdditionalImages`.
- Is the `itemStartDate` filter accepted together with `sellers`? One extra call when the sync is built; the fallback above covers a "no".
