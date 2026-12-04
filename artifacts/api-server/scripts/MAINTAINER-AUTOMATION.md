# Fewer routine steps for the maintainer

Goal: the maintainer is needed only for **production writes, merges, match approvals and spending**. Everything else runs unattended on staging, or as read-only checks and dry runs. No guard, RLS policy or human-only rule (`docs/agents/OPERATING-MODEL.md`) is relaxed.

Three tools (all in `artifacts/api-server/scripts/`):

| Tool | What | Who runs it |
|---|---|---|
| `provider-balance.mjs` | Pixian credits, Soldgraph allowance, today's eBay Browse calls. Free, read-only, numbers only | anyone |
| `seller-images-nightly.mjs` | one unattended **staging** run: precheck → details → store-photos (→ queue) for each seller | a scheduled job, or anyone |
| `apply-production-sql.mjs` | applies guarded production SQL files in order, stops at the first failure, **one** typed confirmation | **the maintainer only**, in a terminal |

## 1. Inventory (4 Dec 2026)

Key: **C** = critical, stays with the maintainer · **A** = automatable with existing permissions · **G** = automatable only if the maintainer grants something new.

### Authorised seller photos → production

| Step | Today | Class | Now |
|---|---|---|---|
| Decide a seller's permission, evidence, eBay/Soldgraph clearance | maintainer | **C** (rights) | unchanged |
| `probe`, `register` command (staging) | maintainer | A | agent runs it from the maintainer's stated evidence |
| `discover`, `precheck`, `details`, `store-photos` (staging) | maintainer, by hand | A | `seller-images-nightly.mjs`; scheduling it is **G** (§2) |
| `queue` a matcher batch (staging) | maintainer | A | nightly `--queue N`, sized to review capacity |
| Start matching (open the batch in Admin) | maintainer opens the page | **G** | matching starts only in the API process, on an admin request. Needs an admin token for the runner, or a CLI processor (follow-up) |
| Confirm / skip matches | maintainer | **C** (approval) | unchanged; batches are ready when they open them |
| `drafts` for new pins | maintainer | A | agent runs it; approving a draft is **C** |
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
- **eBay budget:**
  - it first reads eBay's free rate-limit report;
  - `--details-calls` (default 2,000) is cut so that `--reserve` (default 2,500) of the day's 5,000 Browse calls stay unused for the app and valuation;
  - if the report can't be read, no `details` calls are made.
- **Gates:** each step is an ordinary `seller-images.mjs` command, so every gate still applies: the staging guard, the seller's permission and eBay clearance, call caps and the seller check on every page. Nothing is published, and production is never touched.
- **Output:** a log per step plus `summary.json` in `~/PinHunt-Private/seller-nightly/<date>/`. It exits 1 if any step failed, so a scheduler can report it.
- **Where to schedule it** (maintainer's choice, not set up yet):
  - **this Mac**, as a scheduled task: nothing new to set up, but it runs only while the Mac is awake;
  - **a Render cron job:** runs anywhere, but the staging keys go into Render and it is paid.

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
| Choice of scheduler for §2 | unattended staging runs | to decide |
| eBay `getItems` | fetching details: ~700 calls instead of ~14,000 | rate-limit report lists `buy.browse.item.bulk` at 5,000/day; re-test with `probe` before asking eBay |
| Soldgraph credits | batch pricing | `/usage` on 4 Dec: free plan, one-time allowance used, **947 extra requests left** |
| Pixian credits | cleaning | Account Status on 4 Dec: **81 credits** left (pay-as-you-go pack, valid to Oct 2028) |
| Admin token for the matcher, or a CLI processor | start matching without opening the batch page | follow-up; needs a decision on which |

Pixian and Soldgraph balances need no new access: `provider-balance.mjs` reads both with the existing keys.

**eBay request text** (eBay Developer Program → Support → API access), only if `probe` still gets `403 1100` for `getItems`:

> We'd like access to the Browse API `getItems` method for our production keyset. Our app retrieves listing details for authorised sellers who have given us written permission to use their listing photos; we currently call `getItem` once per listing (about 14,000 calls) and `getItems` would reduce this to about 700 batched calls within our daily quota.
