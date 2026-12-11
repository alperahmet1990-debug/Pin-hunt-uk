# Fewer routine steps for the maintainer

Goal: the maintainer is needed only for **production writes, merges, match approvals and spending**. Everything else runs unattended on staging, or as read-only checks and dry runs. No guard, RLS policy or human-only rule (`docs/agents/OPERATING-MODEL.md`) is relaxed.

Three tools (all in `artifacts/api-server/scripts/`):

| Tool | What | Who runs it |
|---|---|---|
| `provider-balance.mjs` | Pixian credits, Soldgraph allowance, today's eBay Browse calls. Free, read-only, numbers only | anyone |
| `seller-images-nightly.mjs` | one unattended **staging** run: precheck → details → store-photos (→ queue) for each seller, then (→ match) | a scheduled job, or anyone |
| `apply-production-sql.mjs` | applies guarded production SQL files in order, stops at the first failure, **one** typed confirmation | **the maintainer only**, in a terminal |

## 1. Inventory (4 Dec 2026)

Key: **C** = critical, stays with the maintainer · **A** = automatable with existing permissions · **G** = automatable only if the maintainer grants something new.

### Authorised seller photos → production

| Step | Today | Class | Now |
|---|---|---|---|
| Decide a seller's permission, evidence, eBay/Soldgraph clearance | maintainer | **C** (rights) | unchanged |
| `probe`, `register` command (staging) | maintainer | A | agent runs it from the maintainer's stated evidence |
| `discover`, `precheck`, `details`, `store-photos` (staging) | maintainer, by hand | A | `seller-images-nightly.mjs` as a Render Cron Job (§2); you create the job once |
| `queue` a matcher batch (staging) | maintainer | A | nightly `--queue N`, sized to review capacity |
| Start matching (open the batch in Admin) | maintainer opens the page | A | `bulk-images-process.mjs` (§2a), nightly with `--match`: batches are matched before you open them |
| Confirm / skip matches | maintainer | **C** (approval) | unchanged; batches are ready when they open them |
| `drafts` for new pins | maintainer | A | nightly with `--drafts N --drafts-by <profile id>` (§2); approving a draft is **C** |
| Apply 090, 092, 096 to production | SQL editor, file by file | **C** (production write) | `apply-production-sql.mjs 090 092 096 --apply` (§3) |
| Register sellers in production | hand-written SQL | **C** to apply, A to prepare | agent writes a guarded SQL file; applied with the same tool |
| `promote … export` (staging, read) and `check` (production, read) | maintainer | A | agent runs both (dry-run rule, 4 Dec 2026) |
| `promote … import --apply` | maintainer | **C** (production write, typed ref) | unchanged |
| Publish in the production matcher | maintainer | **C** (publish) | unchanged |
| eBay API licence sign-off (launch blocker L2) | maintainer | **C** | unchanged |

### Pixian clean-up of Collectible PinTrader photos

| Step | Class | Now |
|---|---|---|
| `fetch`, `clean --test`, `review` (local, read-only on production) | A | agent |
| `clean --paid` | **C** (spend) until a budget is agreed, then A within it | agent, within the agreed credits; `provider-balance.mjs` checks first |
| Tick approvals in `review.html` | **C** (approval) | unchanged |
| `publish --apply --production` | **C** (production write, typed ref) | unchanged |

### Batch pricing

| Step | Class | Now |
|---|---|---|
| Apply 079, 095 to production | **C** | `apply-production-sql.mjs 079 095 --apply` |
| Budget row + switch the UK/US sources on | **C** (spend, production write) | same tool, `--file <setup.sql>` |
| Check Soldgraph allowance | A | `provider-balance.mjs` (previously needed the dashboard) |
| `market-price-batch.mjs --production` dry run | A (dry-run rule) | agent |
| `--apply` | **C** (spend + production write) | unchanged |
| Check sample prices for false matches | A | agent, read-only |

## 2. Unattended staging runs

```
node --env-file=.env.staging scripts/seller-images-nightly.mjs            # dry run of every step
node --env-file=.env.staging scripts/seller-images-nightly.mjs --apply    # the real run
```

- **Order, per seller:** precheck (free), then `details` (eBay), then `store-photos` (downloads), then `queue` (only with `--queue N`). Cheapest first, so `details` never spends calls on pins that already have photos.
- **Which listings get details first:** search results already carry every photo (checked 4 Dec 2026: 12 of 12 listings had the same photos from search as from `getItem`). Details only add the description and item specifics, which become the matcher's hint. So `details` spends its calls in this order:
  1. listings with a queued photo the matcher left **unmatched**; those photos then go back to "uploaded" with the richer hint, and `--match` tries them again;
  2. listings whose title gave no year or edition;
  3. the rest, oldest first.

  Photos are never waiting on `details`: `store-photos` and `queue` use the photos found by search. eBay refuses `getItems` for this keyset (403 1100, re-tested 4 Dec 2026), so it's one call per listing.
- **Variation listings, with `--variations`:** a "choose your pin" listing shows up in search as one entry with the group's photos only. Each pin in it has its own photos and item specifics, which search never returns (checked 4 Dec 2026: 5 of 5 listings, 6 to 74 photos each, none in search). `variations` runs first for each seller: one call per listing (`getItemsByItemGroup`, which our keyset may use) keeps every pin as a listing of its own, titled with what tells it apart (e.g. "… – Character: Tiana"). The group shots on the search entry are set aside (`rejected`, with the reason) unless already queued. Its calls come out of that seller's details budget. About 460 listings on staging (qualitypins4u 244, disneypinlocators23 213), so a few nights.
- **Then, once, with `--match`:** `bulk-images-process.mjs` (§2a) matches every batch with photos waiting, including the ones just queued. It runs only with `--apply`. Without `OPENAI_API_KEY` it is skipped, not failed, and the summary says why.
- **eBay budget:**
  - it first reads eBay's free rate-limit report;
  - `--details-calls` (default 2,000) is cut so that `--reserve` (default 2,500) of the day's 5,000 Browse calls stay unused for the app and valuation;
  - if the report can't be read, no `details` calls are made.
- **Gates:** each step is an ordinary `seller-images.mjs` command, so every gate still applies: the staging guard, the seller's permission and eBay clearance, call caps and the seller check on every page. Nothing is published, and production is never touched.
- **Output:** a log per step plus `summary.json` in `~/PinHunt-Private/seller-nightly/<date>/`. It exits 1 if any step failed, so a scheduler can report it.
- **Where it runs:** a Render **Cron Job** (maintainer decision, 4 Dec 2026), set up below.

### Render Cron Job `seller-images-nightly-staging`

You create it in the Render dashboard: **New → Cron Job**, from this repository, branch `main`. Agents don't create or deploy Render services.

| Setting | Value |
|---|---|
| Name | `seller-images-nightly-staging` |
| Schedule | `30 5 * * *` (05:30 UTC daily). eBay's daily Browse allowance resets at 08:00 UTC, so the run uses that day's leftover calls, still keeping the reserve |
| Build command | `NODE_ENV=development npx --yes pnpm@9.15.9 install --frozen-lockfile` (the same install as the API service; the seller tool needs `sharp`, `@supabase/supabase-js` and `esbuild`) |
| Command | `node artifacts/api-server/scripts/seller-images-nightly.mjs --apply --log-dir /tmp/seller-nightly` |

**Environment, staging only:**
- `NODE_VERSION=24`
- `PINHUNT_ENV=staging`
- `STAGING_PROJECT_REF`, `PRODUCTION_PROJECT_REF`
- `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, both **staging**
- `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`

Reuse the values the staging API service (`Pin-hunt-uk`) already holds. **No production key, Pixian or Soldgraph key goes on this job**: it doesn't need them, so it can't spend them or reach production. `OPENAI_API_KEY` goes on only if you turn matching on (below).

**Safety:**
- The staging guard runs first, and again in every step. It refuses unless the target holds the staging marker bucket.
- Each step keeps the seller checks: active registration, permission, eBay clearance.
- The details budget keeps 2,500 of the day's Browse calls in reserve, and is 0 if the quota can't be read.
- Nothing is published, and the job has no production key.

**Watching it:** the last log line of each run is a JSON summary (counts only). `"failed": 0` means every step worked; a failed run exits 1, so Render marks it failed and emails you. Per-step logs go to `/tmp` on the job and disappear with it: re-run a step by hand to see one in full.

**Queueing for review:** the command doesn't use `--queue`, so it makes no matcher batches. Once review keeps up, add `--queue 50` (50 photos per seller per night) to the command.

**New pins overnight:** add `--drafts 20 --drafts-by <your staging profile id>` to the command. After each seller's photos are stored, up to 20 listings that match no catalogue pin (`possible_new_pin`, with enough detail; `SELLER-IMAGES.md` step 6) become pin submissions in your name, waiting in **Admin → Pin submissions**. The profile id must be an admin's (`profiles.is_admin`); otherwise the drafts step fails and the run reports it. Nothing enters the catalogue until you approve one. Each listing gets one draft at most, so re-runs never repeat one. It makes no eBay, AI or Pixian calls. Size `N` to what you can review. `--drafts` is at most 50 per seller, and the whole run drafts at most `--drafts-total` (default and maximum 100) across all sellers: sellers run in turn, and each gets what the earlier ones left.

**Variation listings:** add `--variations` to the command (no new settings) to expand multi-variation listings into one listing per pin (§2).

**Matching overnight:** to have batches matched before you open them:
1. Add `OPENAI_API_KEY` to the job's environment (the staging API service's value).
2. Add `--match` to the command: `node artifacts/api-server/scripts/seller-images-nightly.mjs --apply --match --log-dir /tmp/seller-nightly`.

Cost is about 3 OpenAI calls per photo, under `BULK_MATCH_DAILY_LIMIT` (default 1,500 photos a day; set it on the job to lower it). It never confirms or publishes. Leaving the key off makes `--match` a no-op that the summary reports as skipped.

**Stopping it:** suspend the Cron Job in Render. Revoking a seller (`authorised_sellers.status`) stops that seller on the next run.

**Cost:** Render bills Cron Jobs by run time on a paid instance type. A run is mostly waiting on eBay (about 2,000 calls), so expect a few minutes to tens of minutes a day.

### 2a. Matching without opening the batch

```
node --env-file=.env.staging scripts/bulk-images-process.mjs                      # every batch with photos waiting
node --env-file=.env.staging scripts/bulk-images-process.mjs --batch <id>[,<id>]
node --env-file=.env.staging scripts/bulk-images-process.mjs --clean              # also clean confirmed photos (Pixian test mode on staging)
```

- **What it does:** the same work as opening a batch in Admin. It uses the API's own wiring (`services/bulkImages/deps.ts`), so photos go from "uploaded" to a suggested match, or "unmatched", ready for review.
- **Limits:** the daily caps still apply (`BULK_MATCH_DAILY_LIMIT`, `BULK_AI_DAILY_CALLS`, `BULK_CLEAN_DAILY_LIMIT`). When the match cap is reached it stops, and the rest waits for the next day.
- **Never:** it never confirms a match and never publishes.
- **Staging only:** the staging guard runs first. Production matching stays in the production API.
- **Cost:** about 3 OpenAI calls per photo. With `--clean`, one Pixian call per confirmed photo, which is free and watermarked on staging (`PIXIAN_TEST_MODE`).
- **Needs:** `OPENAI_API_KEY` (in `.env.staging` since 4 Dec 2026).
- **Nightly:** `seller-images-nightly.mjs --match` runs it after the seller steps (§2).
- **Summary line:** the last line is a JSON summary: `matched`, `newSuggested`, `newUnmatched`, `newFailed` and `stillWaiting`.

## 3. Production SQL in one command

```
node --env-file=.env.production scripts/apply-production-sql.mjs --production <ref> 079 095                 # dry run
node --env-file=.env.production scripts/apply-production-sql.mjs --production <ref> 079 095 --apply         # applies
node --env-file=.env.production scripts/apply-production-sql.mjs --production <ref> --file ~/PinHunt-Private/pricing/production-pricing-setup.sql --apply
```

Before anything is applied:
1. **Settings:** `PINHUNT_ENV=production`, the typed ref equals `PRODUCTION_PROJECT_REF`, and `SUPABASE_URL` is that project (`lib/production-guard.mjs`).
2. **Files:** every file must open with its own production guard block, checking the staging marker bucket and `pinhunt_environment()`. Otherwise the whole run refuses. Migration numbers resolve only to `supabase/verify/production-rollout/*.PRODUCTION.sql`.
3. **Database:** a read-only query must show `pinhunt_environment() = 'production'` and no staging marker.
4. **Confirmation:** with `--apply`, the production ref is typed **once** for the whole list. Without a terminal this is impossible, so agents can't apply. The agent guard hook also blocks `api.supabase.com` and `apply-production-sql.mjs --apply` in agent runs.

Then the files run in the order given. The first failure stops the run: a guard raising (each file's guard also refuses if it's already applied), or any SQL error. Later files are not sent. The PostgREST schema cache is reloaded at the end.

**Needs** `SUPABASE_ACCESS_TOKEN` in `.env.production`. This is a Supabase personal access token (Dashboard → Account → Access Tokens). It can reach every project in the account, so:
- create one just for this;
- keep it only in `.env.production`, which is git-ignored;
- revoke it after a rollout if you prefer.

## 4. Access only the maintainer can grant

| Request | Why | Status |
|---|---|---|
| Supabase personal access token in `.env.production` | `apply-production-sql.mjs` (§3) | to create |
| Render Cron Job for §2 (staging keys only) | unattended staging runs | decided 4 Dec 2026: Render; maintainer creates it |
| eBay `getItems` | fetching details: ~700 calls instead of ~14,000 | still refused (403 1100) on 4 Dec 2026. Not needed for photos (search has them all); details are ordered so the calls go where they help (§2) |
| Soldgraph credits | batch pricing | `/usage` on 4 Dec: free plan, one-time allowance used, **947 extra requests left**; upgraded to Lite (2,000 requests per rolling 30 days) the same day. PAYG top-ups on a paid plan are $3 per 1,000 and never expire |
| Pixian credits | cleaning | Account Status on 4 Dec: **81 credits** left (pay-as-you-go pack, valid to Oct 2028) |
| OpenAI key on the Render job | nightly matching (`--match`, §2) | in `.env.staging` since 4 Dec 2026; on the job: to decide |

Pixian and Soldgraph balances need no new access: `provider-balance.mjs` reads both with the existing keys.

**eBay request text** (eBay Developer Program → Support → API access), only if `probe` still gets `403 1100` for `getItems`:

> We'd like access to the Browse API `getItems` method for our production keyset. Our app retrieves listing details for authorised sellers who have given us written permission to use their listing photos; we currently call `getItem` once per listing (about 14,000 calls) and `getItems` would reduce this to about 700 batched calls within our daily quota.
