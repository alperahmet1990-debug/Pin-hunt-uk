# Valuation search experiment (#1118)

A controlled test of the Soldgraph eBay sold search before changing production: the same pins, searched four ways on the same day.

| Scenario | Query | Rows per search |
|---|---|---|
| A | title query (today, `shortKeywordQuery`) | 40 (no `count` sent, as today) |
| B | title query | 200 (`count=200`) |
| C | enriched query (`queries.ts` `enrichedQuery`, launch-audit 19e §1.3) plus a title-query fallback when it finds nothing | 40 |
| D | enriched query plus fallback | 200 |

C vs A and D vs B isolate the query; B vs A and D vs C isolate the page size. Soldgraph charges 1 request per search at any `count`, so B and D cost the same as A and C.

**Nothing here writes to any database.** `sample` reads through a client that throws on anything but a select. `run` uses the existing Soldgraph client (limiter, retries, idempotency keys, budget hard stop) with an in-memory usage store, so no `provider_usage` rows are written; the hard stop is `--max-credits`. Results go only to `--out`, which must be a private folder outside the repository (results hold listing titles and links). Keys are never printed.

Code: `src/services/market/experiment/` (bundled at run time, like `market-refresh.mjs`). Tests: `experiment.test.ts` there and `experiment.test.mjs` here.

Run every command from `artifacts/api-server`, with Node 22.18+.

## 1. Build the sample (read-only)

```
node --env-file=.env.production scripts/valuation-experiment/experiment.mjs sample --production <production ref> --out ~/PinHunt-Private/valx
```

- Production is allowed for reads only: the demand signals (collections, live eBay listings, seller photos, past searches) exist only there. It checks `PINHUNT_ENV=production`, `PRODUCTION_PROJECT_REF` = the ref you type, a different `STAGING_PROJECT_REF`, the `SUPABASE_URL`, and that the project has no staging marker bucket. Without `--production` it runs the staging guard instead (`--env-file=.env.staging`).
- It reads the verified catalogue with light columns, keyset-paged with a pause between pages (about 120 small requests), plus `user_pins`, `market_listings` (live eBay rows), `pin_images` (seller photos) and `market_price_requests` (past searches). Then the full records of the ~250 chosen pins.
- Strata (seed `pinhunt-1118` unless `--seed`): US 200 = popular 40, recent 2025–26 40, older ≤2019 30, LE ≤3000 30, Loungefly 25, mystery sets with 1–2-word titles 25, Paris on US 10; UK 50 = Paris 25, Disney Store UK / UK origin 15, popular in the UK (live UK listing or seller stock) 10. Each stratum is half already-searched, half never-searched where possible. A pin is drawn for one stratum and tagged with all it belongs to.
- Writes `sample.json` and `sample.csv` (every pin with its A/B query and its C/D query and fallback). **Eyeball `sample.csv` before approving the run.**

## 2. Plan the credits (no network)

```
node scripts/valuation-experiment/experiment.mjs plan --sample ~/PinHunt-Private/valx/sample.json
node scripts/valuation-experiment/experiment.mjs plan --fixture        # a synthetic 250-pin sample, offline
```

Prints two totals, each as a worst case (every enriched fallback runs) and as an expected figure (40% of fallbacks, 19e):

- **full**: all four scenarios run for real.
- **derived** (`--derive-40-from-200`): only B and D run for every pin; A and C are the first 40 rows of B and D (a 200-row page with the same sort should start with the 40-row page). A and C also run for real on 25 verification pins (`--verify-pins`), and `analyse` reports how often the truncated and real results differ. **Above 5% the derived A/C results are marked invalid** and no 40-row decision is made.

Identical requests (the same query, country and count, for two pins or two scenarios) are sent once.

## 3. Check the allowance

```
node --env-file=.env.production scripts/valuation-experiment/experiment.mjs usage --out ~/PinHunt-Private/valx
```

Calls Soldgraph's `/v1/usage` (free: it "costs no request", see `scripts/lib/provider-balance.mjs`) and writes `usage.json`. `run` only accepts a `usage.json` under 1 hour old. Available = `remaining` + `extra_requests`.

## 4. Run (spends credits: maintainer approval)

```
node --env-file=.env.production scripts/valuation-experiment/experiment.mjs run \
  --sample ~/PinHunt-Private/valx/sample.json --out ~/PinHunt-Private/valx \
  --derive-40-from-200 --execute --approved-by "<name>" --max-credits <N>
```

It refuses, sending nothing, unless all of these hold:

- `--execute` and `--approved-by <name>`;
- `--max-credits N` with N ≥ the plan's worst case and ≤ 1,500 (hard ceiling);
- `usage.json` in `--out` under 1 hour old, showing at least the worst case available;
- `SOLDGRAPH_API_KEY` set (only the key is read; `SOLDGRAPH_ENABLED` is neither read nor changed: the run builds its own client after the gate);
- `--out` outside the repository.

While running:

- At most 2 searches at a time and 50 calls a minute (Soldgraph allows 60).
- First searches go first, 200-row before 40-row. Fallbacks run after them, only where the first search found nothing.
- A query already sent with the other `count` waits 16 minutes. Soldgraph's 15-minute cache is shared by matching searches and charged; this keeps a 40-row search from being served from, or confused with, the 200-row one.
- Each result line records whether Soldgraph reported a cache hit (`cacheHit`, null when it says nothing).
- It stops at once on a quota or budget error, and never sends more than `--max-credits`.
- Results are appended to `results.jsonl` as they arrive, with image and seller fields removed. Re-running the same command resumes and never re-sends a finished search.
- Also written: `plan.json`, `approvals.jsonl`, `run-summary.json`.

## 5. Analyse (offline)

```
node scripts/valuation-experiment/experiment.mjs analyse --sample ~/PinHunt-Private/valx/sample.json --out ~/PinHunt-Private/valx
```

Every row goes through the production path: `mapEbaySoldRow`, per-item dedupe, `matchListing` v2 against the pin's catalogue record, then valuation v2 on the accepted rows. Writes `report.md` and `analysis.json`:

- per scenario and per stratum: raw rows, full pages, unique listings, accepted vs rejected, rejection reasons;
- pins with ≥1 valid sale, valid sales per pin (median/mean), values by band;
- latency p50/p90, credits, credits per medium/high value;
- stored rows per pin under the near-miss cap (20 for 200-row pages);
- paired comparisons with bootstrap 95% CIs and McNemar p: C vs A and D vs B (query), B vs A and D vs C (count), for all pins and for never-searched pins;
- material value changes (band change, a value appearing or disappearing, or Fair moving more than 25%);
- the decision rule and its outcome.

The first `analyse` also writes `validation.csv`: up to 150 accepted listings, sampled across scenarios (seeded). Each row appears once, with every scenario that found it, so one judgement covers them all. It has the pin's title, set, origin, edition and image link, and the listing's title, price and link.

Fill the `judgement` column (`correct`, `wrong` or `unsure`), then run `analyse` again. It reports precision per scenario and band, and the **cost per accurate medium/high value**. It never overwrites a `validation.csv` that already exists.

## What the maintainer provides

- `artifacts/api-server/.env.production` with `PINHUNT_ENV=production`, `PRODUCTION_PROJECT_REF`, `STAGING_PROJECT_REF`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (read only here) and `SOLDGRAPH_API_KEY`, the same key as on Render.
- The approval: the name, and `--max-credits`.
- A private `--out` folder, e.g. `~/PinHunt-Private/valx`.
- The judgements in `validation.csv`.
