# Market data: rights, retention and provenance

This is the single record of what PinHunt may do with marketplace price data, and why. It keeps two things apart:
- **Soldgraph's own terms**, which govern PinHunt's use of the Soldgraph service and its data.
- **Marketplace terms** (eBay, Vinted, Whatnot), which Soldgraph cannot grant.

Code paths, flags and tickets that rely on a statement here link back to it.

Last updated: 11 Dec 2026, evening (Soldgraph's written answer on active listings, §1a; sections 2, 5 and 8 updated). Earlier on 11 Dec: source controls and pending clarification (§3a, §8). Before that: 21 Oct 2026 (maintainer).

## 1. Soldgraph: confirmed in writing

On 21 Oct 2026 the maintainer received **written confirmation directly from Soldgraph** covering PinHunt's intended use. The correspondence is held by the maintainer and is not stored in this repository.

| Use | Status |
|---|---|
| Publicly display individual sold listings: price, sold date and the original marketplace link | **Confirmed by Soldgraph** |
| Calculate and publish our own valuations, ranges, confidence scores and comparable-sale counts | **Confirmed by Soldgraph** |
| Keep historical sale records and metadata with no retention limit and no deletion requirement | **Confirmed by Soldgraph** |
| Attribution to Soldgraph | **Optional** (Soldgraph does not require it) |
| Rights in the underlying marketplace data | **Not granted by Soldgraph.** Soldgraph is not licensed by the underlying marketplaces and cannot grant third-party marketplace rights. See section 2. |

This replaces the earlier status, "pending written redistribution confirmation" (#403, #411 build notes of 18 Oct 2026). The maintainer's earlier review of the public Terms of Service and commercial API documentation still stands as background.

## 1a. Soldgraph: active listings and asking-price estimates, confirmed in writing (11 Dec 2026)

On 11 Dec 2026 the maintainer received a written answer from Kyle at Soldgraph. The correspondence is held by the maintainer and is not stored in this repository. **It covers Soldgraph's own Terms and service only.**

| Question | Soldgraph's answer (scope) |
|---|---|
| Derived valuations from **active** listings | **Yes.** Like our sold-based estimates, they are our own work and may be shown commercially. Labelling them as asking-price estimates is, in Soldgraph's words, "the right call". |
| Retention | **Yes.** Soldgraph's Terms set no time limit and no deletion rule for active listings or asking-price history, the same as for sold data (§1). |
| Combining marketplaces | **Yes.** Source labels such as "Listed on eBay UK" or "Listed on Vinted" are good practice. |
| Counts, ranges, links | Soldgraph sets **no limits** on any of these. Linking to the original listing is encouraged. |
| Marketplace permissions | **Unchanged from 21 Oct.** Soldgraph collects publicly visible listing data, and no marketplace licenses or endorses it, so it **cannot grant rights on a marketplace's behalf**. Under Soldgraph's Terms, PinHunt is responsible for complying with the laws and third-party terms that apply to it. |

**What this does not mean.**
- This is **not permission from eBay, Vinted or any other marketplace**.
- It settles what Soldgraph's own Terms allow. It does not settle whether a marketplace's terms restrict the same use. Section 2 tracks that separately.
- Do not cite §1 or §1a as marketplace permission anywhere in code, tickets or copy.

**Direction (maintainer, 11 Dec 2026):** Soldgraph is to be PinHunt's primary marketplace data provider for both sold and active listing evidence. Direct eBay API use is limited to shopping and referral, under the safeguards in §3a.

## 2. Marketplace terms: not resolved

Soldgraph's confirmation does not cover the marketplaces' own rights in their listing content. For each marketplace:

| Marketplace data | What is unresolved | Effect today |
|---|---|---|
| eBay sold and active listings obtained **through Soldgraph** (`soldgraph:ebay_*_sold`, `soldgraph:ebay_*_active`) | Two separate points:<br>1. Whether eBay's terms restrict publicly displaying individual listings or links obtained through a third party.<br>2. **(New, 11 Dec)** Whether PinHunt's own eBay developer agreement reaches eBay data PinHunt obtained from a third party rather than through the API, including for price estimates. The agreement's wording does not settle this either way. Soldgraph's §1a answer does not resolve it, and the question has been put to eBay. The assessment is held off-repo. | Individual listings are **not** shown publicly (flag below). Active sources are off by default (`MARKET_SOURCES_ENABLED_ACTIVE` is empty, and the `market_sources` rows are disabled). **Publishing eBay-derived estimates to collectors waits for eBay's answer or a written maintainer decision**, under the existing publication gates. |
| eBay listings obtained through **our own eBay Browse API key** (`ebay_browse:*`, plus the v1 tables `pin_market_estimates` and `ebay_listing_snapshots`) | Governed by eBay's API License Agreement, which is separate from Soldgraph. Whether it allows using this content for price ranges or valuations is **pending written clarification** (section 8) | Asking ranges and the v1 estimate are hidden by default (section 3a). Feeding valuations and new fetches can be switched off by env. Stored rows are kept; nothing is purged while clarification is pending. |
| Vinted and Whatnot current listings via Soldgraph (`soldgraph:vinted_*`, `soldgraph:whatnot_*`) | Whether those platforms' own terms restrict display of individual listings, or derived estimates. Soldgraph permits both under its Terms (§1a), but cannot grant Vinted's or Whatnot's rights. | Individual listings are not shown publicly. Vinted is to be used as domestic asking-price evidence (UK, FR), off by default until enabled. PinHunt has no eBay-style API agreement with Vinted. |

Until a marketplace's position is resolved, **raw marketplace listings** stay behind a public-display flag that is off in production. Raw listings are individual rows with a price, date or link. This is not a dispute with Soldgraph; it is caution about rights Soldgraph cannot give.

## 3. What each flag gates

| Flag (API server) | Gates | Production | What must be true before turning it on |
|---|---|---|---|
| `SOLDGRAPH_ENABLED` | Any call to Soldgraph (kill switch) | off | Budget row set; staging pilot accepted |
| `MARKET_VALUATION_V2_ENABLED` | Writing and reading per-market valuations (`GET /api/pins/:pinId/market-valuations`) | off | **#411 data quality cleared** for each published market (section 6) |
| Per-market publication allow-list (SG-12, #446) | Which markets' valuations the read returns | none | That market's evidence verified region-true (#411 / #450) |
| `MARKET_VALUE_REFRESH_ENABLED` (PRICE-01, #705) | "Check price" refresh: a signed-in collector can re-run our own eBay Browse search (live asking prices) for one pin via `POST /api/pins/:pinId/market-value/refresh`. A stored value newer than `MARKET_VALUE_REFRESH_FRESH_HOURS` (default 24) is returned with `cached: true` and eBay is not called. At most `MARKET_VALUE_REFRESH_USER_DAILY` (default 20) eBay calls per user per rolling 24 h, else 429 `daily_limit`; cached answers don't count. When off the route returns 404. | off | Security review; staging checks in PRICE-03 (#707) |
| `MARKET_PRICE_REQUEST_ENABLED` | "Get a price": a signed-in collector can start a paid Soldgraph search (eBay UK/US sold, domestic sellers) for one pin. Capped per user and per day; respects the hard monthly budget; answers (including "no sales") are cached. Returns derived values only, never listings. See `artifacts/api-server/scripts/PRICE-REQUEST.md` | off | The searched markets pass the pilot (section 6) and are in the publication allow-list; budget row set with a hard stop |
| `MARKET_COMPS_PUBLIC_ENABLED` (SG-12, #446) | Public comparable-sales endpoint: individual listings with date, price, currency, marketplace and link | **off** | Marketplace terms resolved for the source shown (section 2) |

Turning on valuations never turns on comparable listings; they are separate switches. The flags in the last two rows are added by #446. Until it merges, they don't exist and nothing is exposed.

## 3a. Source controls and the asking-range flag (11 Dec 2026)

Server-side switches, read on each request (a Render env change applies on restart). None of them deletes or rewrites stored data; turning one back restores the previous behaviour.

| Env (API server and refresh scripts) | Effect | Default |
|---|---|---|
| `MARKET_ASKING_RANGE_ENABLED` | Pin page asking range (`GET /api/pins/:pinId/asking-prices`) and the v1 eBay estimate (`GET /api/pins/:pinId/market-value`, `GET /api/pins/market-values`, the "UK asking" chip, "Check price"). Only the exact string `true` turns them on. Off: the asking route answers `200 { asking: [] }`; the v1 GETs answer with no estimates; "Check price" is a 404. The app treats all of these as "no price here", not as an error | **off** |
| `MARKET_SOURCES_DISABLED_DISPLAY` | Sources whose figures are not shown: asking ranges, comparable sales and the v1 estimate (`ebay_browse:v1_estimate`) | none |
| `MARKET_SOURCES_DISABLED_VALUATION` | Sources whose stored rows are not read as valuation evidence, and whose stored values are not published (pin valuations, sold-value tiles, v1 estimate). Before a recompute replaces a current value built from such a source, that value is confirmed in `market_valuation_history` (copied there if missing). If that can't be confirmed, nothing is overwritten | none |
| `MARKET_SOURCES_DISABLED_INGEST` | Sources the refresh (`market-refresh.mjs --apply`, probe, leads probe), price requests and v1 "Check price" refuse to fetch | none |

Each `MARKET_SOURCES_DISABLED_*` is a comma list of exact source ids (`ebay_browse:ebay_gb_active`) or provider prefixes (`ebay_browse:*`), case and whitespace tolerant. Invalid entries are ignored with a warning in the log. A bare `*` is invalid: it never disables everything. Code: `artifacts/api-server/src/services/market/source-controls.ts`.

Direct eBay used for shopping and referral is not affected by any of these: marketplace links, seller photo lookups for authorised sellers, and admin catalogue validation.

The read-only provenance report (`artifacts/api-server/scripts/market/provenance-report.mjs`) lists which sources each stored value and history row used. Its output is private and is written outside the repository.

## 4. Provenance: Soldgraph and eBay Browse kept apart

- **One source id per provider × marketplace × market × sold/active.** Every stored listing row carries its `source_id` in `market_sources`, for example `soldgraph:ebay_gb_sold` versus `ebay_browse:ebay_gb_active`. Soldgraph-sourced eBay data and our own eBay Browse API data are never merged into one row or one source id.
- **The v1 eBay valuation is separate.** It uses its own tables (`pin_market_estimates`, `ebay_listing_snapshots`, migration 016). Valuation v2 does not write them.
- **Derived valuations record which sources they used.** `market_valuations.sources` holds only `source_id`, count and latest date. That is enough to trace a value to its provider without exposing listing detail.
- **Region provenance comes from migration 054 (#450).** It records the site searched, the location filter, the item's country, the displayed currency and whether the price was converted. Rows without it are not regional evidence.

## 5. Retention

**Policy (maintainer, 21 Oct 2026; extended to active listings and asking-price history 11 Dec 2026, per §1a):** historical pricing data, source details and catalogue-matching results are **not deleted automatically just because of their age** (for example, after 90 days). Soldgraph imposes no retention limit for sold data (section 1), or for active listings and asking-price history (section 1a). This covers:
- stored listing rows, accepted and near-miss, with their match score and rejection reason;
- valuations and their history;
- provider usage records.

Deletion still happens when another rule requires it:
- **Marketplace or API licence terms.** eBay Browse API data stays on its configured retention until eBay's licence is reviewed (section 2). While clarification is pending (section 8), no Browse rows, values or history are purged.
- **Data-protection law.** No seller names, images, location text or other personal data are stored in market tables (migrations 049 and 054). If any personal data ever enters them, UK GDPR storage limitation applies to that data.
- **A pin being deleted.** Rows are tied to `pins.id` and cascade.
- **A deliberate maintainer action**, for example `purge_market_listings('<source>', true)` if a plan ends.

**Implementation status:**
- **Today, nothing deletes on a timer.** There is no scheduled job, and `purge` only runs when someone runs it by hand. However, migration 049 still gives every source a `retention_days` value (default 30, at most 365), and the purge command deletes rows past it.
- **SG-12 (#446) changes this.** Soldgraph sources get no age-based expiry: migration 055, staging first, never applied by an agent. `purge` will then leave Soldgraph rows alone unless the maintainer deletes them explicitly. Each recalculated valuation is also kept as a history row instead of only overwriting the last one.
- **Until 055 is applied, don't run `market-refresh.mjs purge --apply`.**

## 6. Data quality: blocker on publishing regional values

#411 found that the pilot's FR eBay sold values were UK sales converted to euros, and that UK values included international sales. #450 (merged) adds domestic-only searches and region provenance.

Until the pilot is re-run and the results verified, **no regional valuation is published**. In particular, no FR value is published, and no UK value either until its re-run is checked. Technical work continues on staging.

## 7. Attribution

Soldgraph attribution is optional. #410 may show a neutral "Based on N recent sales" line with or without naming Soldgraph. If a marketplace is named next to its own listings, follow that marketplace's brand rules once section 2 is resolved.

## 8. Pending clarification (11 Dec 2026)

**Soldgraph has answered (§1a).** eBay has not. Two eBay questions are open:
1. Whether content from **our own eBay Browse API key** may be used to calculate or show price ranges and valuations. This was the original question.
2. Whether the developer agreement reaches eBay data **bought from a third party** (Soldgraph) rather than obtained through the API (section 2).

Until eBay answers:

- **Shown:** nothing derived from our own eBay Browse key. The asking range and the v1 eBay estimate are off by default (`MARKET_ASKING_RANGE_ENABLED`).
- **Valuations:** the maintainer may set `MARKET_SOURCES_DISABLED_VALUATION=ebay_browse:*`. Stored values that used Browse rows then stay stored but are not published, and recomputes use the remaining sources.
- **Fetching:** the maintainer may set `MARKET_SOURCES_DISABLED_INGEST=ebay_browse:*` to stop new Browse fetches for pricing.
- **Kept:** stored Browse listing rows, values and history are kept with their provenance. Nothing is purged while clarification is pending. The existing 30-day `retention_days` on the Browse sources is unchanged, and `purge` still runs only when someone runs it by hand.
- **Unchanged:** shopping and referral uses (section 3a).

- **Soldgraph eBay and Vinted active sources:** implementation and offline testing continue. They stay off by default, and turning any on is a separate maintainer approval. The paid 250-pin experiment needs its own approval. Its eBay scenarios touch question 2; its Vinted scenarios don't.

Rollout and rollback steps: `ASKING-SAFEGUARDS-RUNBOOK.md`. When eBay's written answer arrives, update sections 2, 3a and 5 and record the decision here.
