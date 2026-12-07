# Authorised seller images (staging)

This gets an authorised seller's photos and pin information into a private staging repository. From there you send chosen batches to the **existing** Bulk Image Matcher (`docs/admin/BULK-IMAGE-MATCHER.md`), which handles matching, review, Pixian and publishing.

- **Run by:** the maintainer, on their own machine, against **staging** (the staging guard refuses anything else). Agents never run it.
- **Default:** every command is a dry run until you add `--apply`.
- **Approved sellers:** see [Approved sellers](#approved-sellers) below. The list of record is the `authorised_sellers` table in staging; this table mirrors it for review.

| Piece | Where |
|---|---|
| Repository tables + private bucket | `supabase/migrations/090_authorised_seller_images.sql` (draft, staging, applied by hand) |
| CLI | `scripts/seller-images.mjs` |
| Logic + tests | `scripts/lib/seller-images.mjs`, `scripts/lib/seller-images.test.mjs` |
| Matcher hint (listing title + attributes) | `src/services/bulkImages/match.ts` (`MatchHint`), `pipeline.ts` |

Kept apart from valuation: no prices are kept, and nothing writes to `market_*`, `pin_market_estimates` or `ebay_listing_snapshots`. eBay calls share the app's Browse quota (5,000/day), so every command has a call budget (`--max-calls`, at most 1,000).

## Approved sellers

The maintainer has confirmed photography permission for each seller below. A seller is approved for ingestion only once its `authorised_sellers` row exists (step 2) with `status = active`.

| Seller (as named) | Platform | eBay username | Permission | Route | State (30 Nov 2026) |
|---|---|---|---|---|---|
| DisneyPinLocators23 | eBay | `disneypinlocators23` (probe-verified 29 Nov) | Written, via eBay message | eBay (3a) once the API-terms review is recorded; otherwise archive (3b) | ~8,420–8,440 active listings (probe) |
| Dream499 | eBay | `dream499pins` (probe-verified 30 Nov; `dream499` is not a username) | Photography permission granted; record where the evidence is held at `register` | as above | registered in staging 30 Nov (active); count not yet recorded |
| My-D Pins | eBay | `mydpins` (probe-verified 30 Nov; "My-D Pins" is the store name) | as above | as above | registered in staging 30 Nov (active); count not yet recorded |
| QualityPins4U | eBay | `qualitypins4u` (probe-verified 30 Nov) | as above | as above | registered in staging 30 Nov (active); 2,296 active listings (probe, category 1) |
| **BALELE** | **direct (not eBay)** | n/a | Supplying original photography directly | **3b only** (`--platform direct`, `import-files`) | waiting for their files |

**Decision, 30 Nov 2026 (maintainer): use the eBay API route** for Dream499 (`dream499pins`), My-D Pins (`mydpins`) and QualityPins4U (`qualitypins4u`).
- **Basis:** each seller's permission covers using their listing photos retrieved through the API.
- **Recording it:** the maintainer sets `ebay_api_storage_cleared = true` and `ebay_api_clearance_notes` on each seller's `authorised_sellers` row ("Clearing a seller for the eBay route" below). `discover`, `details` and `store-photos` then keep data for that seller.
- **Unchanged:**
  - every other gate: staging only, call budgets, the seller check on every page;
  - the precheck skip;
  - the requirement that you approve each photo in the matcher before anything is published.

**BALELE is kept separate on purpose.** They supply their own original photographs, so they are registered with `--platform direct` and only use `import-files`. Their photos carry their own permission row and go in their own matcher batches. Don't register them under an eBay username or mix their photos into an eBay seller's batch.

### Onboarding Dream499, My-D Pins and QualityPins4U

Run from `artifacts/api-server`, with `EBAY_ENVIRONMENT=production` in front of eBay commands (see Probe results). For each seller:

1. **Verify the username and count the listings** (5 Browse calls, nothing stored). The report's `username` block shows `verified: true` and `exactUsername`, which is the spelling to register. A name with a space is refused before any call is made.

   ```
   EBAY_ENVIRONMENT=production node --env-file=.env.staging scripts/seller-images.mjs probe --seller dream499pins --out /tmp/probe-dream499pins.json
   EBAY_ENVIRONMENT=production node --env-file=.env.staging scripts/seller-images.mjs probe --seller mydpins --out /tmp/probe-mydpins.json
   EBAY_ENVIRONMENT=production node --env-file=.env.staging scripts/seller-images.mjs probe --seller qualitypins4u --out /tmp/probe-qualitypins4u.json
   ```

   - `marketplaces.EBAY_GB.total` and `marketplaces.EBAY_US.total` are the **available listing counts**.
   - If `verified` is false with 0 listings, either the username is wrong or their pins sit outside category `1`. Re-run with `--category`, using the categories in the report.

2. **Register** with the `exactUsername` from step 1, and say where the permission evidence is held (no contact details). Add `--apply` once the dry run looks right.

   ```
   node --env-file=.env.staging scripts/seller-images.mjs register --seller <exactUsername> --display-name "Dream499" \
     --evidence "eBay message, <date>, screenshot held by maintainer" --granted <yyyy-mm-dd> --public-display --allow-modification
   ```

   Only pass `--allow-modification` if the permission covers Pixian clean-up, cropping and the watermark. Without it, `queue` refuses the seller.

3. **Then, in this order** (cheapest first):
   1. `discover`: about 1 call per 200 listings;
   2. `precheck` (step 3c): free; it uses the titles `discover` saved;
   3. `details`: 1 call per listing, skipping what `precheck` set aside;
   4. `store-photos`, then `queue`.

### Clearing a seller for the eBay route

Run in the **staging** SQL editor, once per seller, with notes saying who decided and on what basis:

```sql
update authorised_sellers
   set ebay_api_storage_cleared = true,
       ebay_api_clearance_notes = 'Maintainer decision 30 Nov 2026: seller permission covers use of their listing images via the eBay API.'
 where platform = 'ebay' and platform_username in ('dream499pins', 'mydpins', 'qualitypins4u')
returning platform_username, ebay_api_storage_cleared;
```

To undo it for a seller, set `ebay_api_storage_cleared = false`. Everything already stored stays in the private bucket until you delete it.

### BALELE (direct supplier)

```
node --env-file=.env.staging scripts/seller-images.mjs register --platform direct --seller balele --display-name "BALELE" \
  --evidence "<where their written permission is held>" --granted <yyyy-mm-dd> --public-display --allow-modification [--apply]
node --env-file=.env.staging scripts/seller-images.mjs import-files --platform direct --seller balele --dir ~/balele-photos [--manifest balele.csv] [--apply]
node --env-file=.env.staging scripts/seller-images.mjs precheck --platform direct --seller balele --limit 2000 [--apply]
node --env-file=.env.staging scripts/seller-images.mjs queue --platform direct --seller balele --limit 50 [--apply]
```

## Probe results: disneypinlocators23 (29 Nov 2026)

- **Active listings:** about 8,420–8,440 reachable through Browse (category 1, EBAY_GB). Under the 10,000 cap, so no category split is needed.
- **`getItem`:** works. It returns several photos per listing (4 in the sample), item specifics (5 in the sample), `itemCreationDate`, and a near-empty description (16 characters). Titles and item specifics carry the information.
- **`getItems`:** restricted for this app (403 `1100 Access denied`). `details` falls back to `getItem`: about 8,430 calls, spread over days under `--max-calls`, or ask eBay for `getItems` access (about 425 calls).
- **Photo sizes:** summaries give 225 px thumbnails; photos are fetched at 1600 px.
- **Soldgraph:** at the 29 Nov probe its published description showed no seller filter. Soldgraph has since confirmed `/v1/ebay/sold?seller=<username>`; see [Sold listings (Soldgraph)](#sold-listings-soldgraph).
- **Keys:** the probe needs production eBay keys. `.env.staging` sets `EBAY_ENVIRONMENT=sandbox`, so run eBay commands with `EBAY_ENVIRONMENT=production` in front, which doesn't change the file.

**Still needed:** sold and historical photos must come from the seller (archive plus Seller Hub exports). Keeping anything from the eBay API needs the API-terms review recorded on the seller's row.

## What is retrievable, and what blocks it

| Source | Retrievable? | Blocker |
|---|---|---|
| Active eBay listings (Browse, `sellers:{…}` filter) | **Yes.** Count, titles, main and extra photos, item specifics and descriptions. The exact numbers come from `probe` (step 1) | Up to 10,000 per category query; `discover` splits by sub-category past that. **Keeping** any of it needs the eBay API-terms review (below) |
| Sold / ended eBay listings | **Last ~90 days, through Soldgraph** (`sold-sync`, migration 093) | The Browse API only returns active listings. Soldgraph's `/v1/ebay/sold?seller=` returns about 90 days of a seller's sales, one photo each, and needs `soldgraph_cleared` on the seller's row. Older sales still need the seller's own archive (3b). The Trading API `GetSellerList` needs the seller to sign in to eBay with our app |
| The seller's own photo archive and exports | **Yes**, with `import-files` | None from eBay's terms: the files come from the seller, not the eBay API |

**The eBay API-terms blocker.** Listing photos *and* text retrieved through the eBay API are "eBay Content" under the eBay API License Agreement. That agreement allows only temporary copies, freshness limits of 6–24 hours, and deletion once a listing ends.

The seller's written permission covers *their copyright*, not *eBay's licence*. So until a human records a review with `ebay_api_storage_cleared = true` and `ebay_api_clearance_notes` on the seller's row, eBay commands only **count**: nothing from the eBay API is kept.

Two routes don't need that review:
- `import-files`, with the seller's original photos, ideally plus a CSV export of their listings: item number, title and description;
- the seller's Seller Hub reports (active and sold), sent by the seller. Those are their own data, not the API.

## Steps

From `artifacts/api-server`, with `.env.staging` holding the staging Supabase keys plus `EBAY_CLIENT_ID` / `EBAY_CLIENT_SECRET` (production keyset, read-only use).

### 1. Probe: what can actually be retrieved (5 HTTP requests, nothing stored)

```
node --env-file=.env.staging scripts/seller-images.mjs probe --seller disneypinlocators23 --out /tmp/seller-probe.json
node --env-file=.env.staging scripts/seller-images.mjs probe-soldgraph --seller x
```

- `probe` makes one token request and 4 Browse calls:
  - a seller search on `EBAY_GB` (200 listings, plus category counts);
  - the same search on `EBAY_US` (count only);
  - `getItems` for 20 listings;
  - `getItem` for 1 listing.
- Its report gives:
  - **active listing totals** per marketplace, and whether they're over 10,000;
  - categories, gallery sizes (photos per listing), whether descriptions and item specifics come back, the item-specific names, sample extracted attributes, and repeated picture keys;
  - how many calls a full `discover` and `details` would need.
- `probe-soldgraph` reads Soldgraph's public API description. It is free and needs no key.

The probe searches eBay's **Collectables** category (`1`), where Disneyana sits. If the totals are well below the seller's ~8,500, re-run with `--category <id>` using the categories in the report.

### 2. Register the seller and their permission

```
node --env-file=.env.staging scripts/seller-images.mjs register --seller disneypinlocators23 \
  --display-name "DisneyPinLocators23" --evidence "eBay message, <date>, screenshot held by maintainer" \
  --granted 2026-11-20 --public-display --allow-modification [--apply]
```

- `--evidence` says **where** the proof is held. Don't put contact details in it.
- `--allow-modification` must reflect the permission: Pixian clean-up, cropping and the PinHunt watermark all modify the photo.
- Revoke or suspend a seller by setting `status` / `revoked_at` on the row. Every command then refuses that seller.

### 3a. eBay route (only after the API-terms review is recorded)

```
node --env-file=.env.staging scripts/seller-images.mjs discover --seller disneypinlocators23 --max-calls 60 [--apply]
node --env-file=.env.staging scripts/seller-images.mjs details  --seller disneypinlocators23 --max-calls 450 [--apply]
node --env-file=.env.staging scripts/seller-images.mjs store-photos --seller disneypinlocators23 --limit 200 [--positions 0] [--apply]
```

- **Without the review**, `discover` still runs: it counts listings and photos and keeps nothing. `details` and `store-photos` refuse, naming the blocker.
- **Cost** for about 8,500 listings:

  | Command | Calls | Notes |
  |---|---|---|
  | `discover` | ~43 | 200 listings per call |
  | `details` | ~425 | 20 listings per call |
  | `store-photos` | none | photo downloads only, `i.ebayimg.com` at 1600 px. Main photos only by default (`--positions 0`) |

- **Re-running** is safe: listings and photos are unique per seller, and already-stored photos are skipped.

### 3c. Precheck: skip pins that already have a catalogue photo (free)

```
node --env-file=.env.staging scripts/seller-images.mjs precheck --seller disneypinlocators23 --limit 2000 [--recheck] [--retry-after-days N] [--apply]
```

- **When:** straight after `discover` (or `import-files`), and before `details`, `store-photos` and `queue`. All three leave out what it sets aside, so `details` spends no `getItem` calls on pins that already have photos.
- **Cost:** no AI, no eBay, no Pixian, no downloads. It makes one or two catalogue searches per listing against staging, using `search_catalogue_pins_limited` (migration 101: the database's own text search, stopping at the limit) or, before 101 is applied, `search_catalogue_pins`.
- **Disk IO (5 Dec 2026):**
  - a listing whose result hasn't changed gets only its `catalogue_checked_at` updated;
  - a listing left `unchecked` (its search failed) is tried again by the next run, or with `--retry-after-days N` only once N days have passed;
  - the nightly run uses 7 days and checks at most 1,000 listings per seller.
- **What it records** on each listing, in `seller_items.catalogue_check`, plus the PinHunt ids it considered:

  | Result | Meaning | Later |
  |---|---|---|
  | `missing_image` | no plausible catalogue pin has a real photo | processed |
  | `possible_new_pin` | no catalogue pin found | processed |
  | `ambiguous` | mixed, or more than 8 candidates | processed |
  | `has_image` | every plausible pin already has a real catalogue photo | **skipped** by `store-photos` and `queue` |
  | `not_a_pin` | the pin filter says it isn't a pin | **skipped** |

- **How candidates are found and scored** (the listing-first match, `prematchItem`):
  - catalogue pins with the listing's LE size (and year ±1), plus the indexed word search (`search_catalogue_pins`) on its two most distinctive words, and its most distinctive word in that year;
  - each candidate is scored on how many of the listing's distinctive words it has (codes such as WDI, DEC and DSSH also match their spelled-out forms), with LE size and year adding or taking points, so series siblings are told apart;
  - the scores are stored with the candidates and passed to the matcher as its shortlist.
- **Conservative on purpose:**
  - `has_image` and `missing_image` need a **strong** match: a clear lead over the next candidate, or the only one with every distinctive word;
  - a listing is skipped only on a strong match to a pin that already has a photo;
  - hotlinked eBay images don't count as photos.
- **Strong matches first:** `--only missing_image` on `details`, `store-photos` and `queue` works through only the listings whose pin has no catalogue photo. It takes any precheck results, comma-separated.
- **Overrides:**
  - `--include-imaged` on `details`/`store-photos`/`queue` processes skipped listings anyway;
  - `--recheck` re-runs listings checked before, e.g. after new catalogue photos are published.
- **Afterwards:**
  - the matcher's own rule still applies: a confident match to a pin that has a photo is set aside, never replaced;
  - `queue` scores listings precheck hasn't seen (and skips a strong match to a pin that has a photo), and warns that it did.

### 3b. Seller archive route (no eBay API)

```
node --env-file=.env.staging scripts/seller-images.mjs import-files --seller disneypinlocators23 --dir ~/seller-archive [--manifest listings.csv] [--apply]
```

- **Manifest (optional CSV).** Recognised columns:
  - `file`
  - `item number` (or `item_id`, `sku`, `custom label`)
  - `title`, `description`, `url`, `position`

  Any other column (e.g. `Character`, `Year`, `Edition size`, `Set`) is kept as an item specific and used for attributes. Files sharing an item number become one item with several photos.
- **Without a manifest**, each file is its own item.

### 4. Check the repository

```
node --env-file=.env.staging scripts/seller-images.mjs status --seller disneypinlocators23
```

### 5. Queue a batch into the Bulk Image Matcher

```
node --env-file=.env.staging scripts/seller-images.mjs queue --seller disneypinlocators23 --limit 50 [--set "Summer Fun"] [--positions 0] [--include-imaged] [--apply]
```

- **What it creates:** one ordinary bulk batch, at most 500 photos. Supplier, permission basis and public display come from the seller's record.
- **What each photo carries:**
  - `description.hint`: the listing title, characters, pin name, LE size, park and set/series;
  - its caption (`original_filename`): `eBay <item id> · <title>`.
- **What it skips:**
  - listings that look like lots or "choose your pin" (`--include-lots` to override);
  - listings the precheck marked `has_image` or `not_a_pin` (step 3c);
  - photos whose bytes are already in the matcher;
  - near-duplicate photos, already marked `duplicate` when stored.
- **Nothing is matched here.** Matching starts when you open the batch in **Admin → Bulk Image Matcher**. The usual daily AI and Pixian limits apply.

**In the matcher,** the hint adds the seller's characters, words and sets to the catalogue search, and gives the title to the ranking as a clue. The photo still decides: the hint can't make a match *confident* without the reference-picture check.

If the confident match **already has a catalogue photo**, the item is **set aside** (`skipped`, with a note; Reopen to override). Hotlinked eBay fallback images don't count as catalogue photos.

Nothing is published without your review. Replacing an existing photo still needs "Replace it".

### 6. Draft new pins for admin review (needs migration 092)

Listings that match no catalogue pin (`possible_new_pin`) and have enough detail become pin submissions, in the same queue you already review. Run from `artifacts/api-server` with the same staging environment file as the other commands:

```
node --env-file=<staging env file> scripts/seller-images.mjs drafts --seller qualitypins4u --limit 50 --submitted-by <your profile id> [--apply]
```

- **Enough detail** means:
  - a pin name;
  - a set or series, or at least one character;
  - an LE size or a release year.
- **Never drafted:**
  - lots and listings that aren't pins;
  - listings with no stored photo;
  - listings that already have a draft (one per listing, enforced by the database).
- **What each draft carries:**
  - name, brand (Disney unless the listing says otherwise), set/series, park, year, edition type and size, and characters;
  - a note naming the seller and the listing;
  - the listing's main photo, copied into the private `pin-submissions` bucket;
  - the seller's credit, when the seller allows public display.
- **Review:** in **Admin → Pin submissions**, as for a collector's submission. Check the details against the photo, then **Approve & add to catalogue**. Nothing is in the catalogue or public until you approve. When you approve, the new pin's photo is recorded with the seller's credit.
- `--submitted-by` is your own profile id (`profiles.id`): drafts are submitted in your name. It must be an admin profile (`profiles.is_admin`); otherwise the command refuses before reading anything, dry run included.
- The seller's permission must allow public display and modification.

## Credit in the app (needs migration 092)

A photo that came from an authorised seller shows **"Photo: <credit>"** under it on the pin page:
- **What it shows:** `authorised_sellers.attribution_text`, or the seller's display name if that's empty.
- **When:** only for a seller with `allow_public_display = true` and `status = 'active'`.
- **Where it's stored:** `pin_images.attribution_text`. It's set when the matcher publishes the photo, or when you approve a seller draft. 092 backfills seller photos that are already published.
- **Who can set it:** only the API server or an admin. A collector can't credit their own upload to a seller.

## Provenance

`pin_images` (`source = 'pinhunt_bulk_upload'`, `source_record_id` = bulk item) → `seller_photos.bulk_item_id` → `seller_items` (listing id, original title, description and item specifics, extracted attributes, `extractor_version`) → `authorised_sellers` (permission and evidence; eBay terms review).

The original photo stays in the private `seller-archive` bucket, so attributes can be re-extracted and photos re-queued later.

## Sold listings (Soldgraph)

Needs migration 093 in **staging**. Sold listings go into the same `seller_items` / `seller_photos` repository as active ones (`source = 'ebay_ended'`, `sold_at`, `provenance`). From there they follow the same path: precheck → store-photos → queue → Bulk Image Matcher → your approval. Nothing is published by these commands, and none of them calls AI or Pixian.

**What a run does, per seller and country** (`GET /v1/ebay/sold?seller=<username>&sort=recently_sold&count=200&country=<c>`, following `next_page`):
- **Seller check.** Every row's `seller_username` must equal the registered username. Rows from anyone else are dropped and counted. A page with rows but none from the seller stops the run.
- **Dedupe.** A sold item already held as an active listing, or seen in another marketplace, updates that row; it never adds a second one (`ebay_item_id`, generated by 093). A photo whose eBay image key the seller already has is not added again. Hash duplicates are still caught later by store-photos and the matcher.
- **Stored per listing:** item number, title, extracted attributes, eBay-hosted photo URL (requested at 1600 px), sold date, and provenance (provider, route, countries, first/last seen, request ids). Prices are not stored here; valuation keeps its own Soldgraph data.
- **Priority and cost order:** precheck marks listings whose pin already has a photo, so store-photos and queue skip them. Matching and duplicate checks run before any Pixian call, as for active listings.

**Gates:**
- **Two kill switches:** `SOLDGRAPH_ENABLED=true` (shared with valuation) **and** `SELLER_SOLD_SYNC_ENABLED=true`. They're read from the environment, so they decide whether a run (or a scheduled job) **starts**; changing them doesn't affect a run that's already going.
- **Stopping a run that's already going:**
  - **From anywhere:** set this month's `provider_budgets` row for `soldgraph_seller_images` to `limit_credits = 0` (or to what's already used). Every page reserves its credit in the database first, so the next page is refused and the run stops (`stoppedBy: BudgetExceededError`).
  - **On the machine running it:** Ctrl+C.
  - Either way, the position is saved after every page, so the same command resumes later.
- **Its own budget**, separate from valuation: provider `soldgraph_seller_images`. With no `provider_budgets` row for the month, the budget is **0**: nothing is spent.
- **Per run:** `--max-credits N` is required (at most 2,000; 1 credit per page of 200). `--max-pages` per country is at most 100, Soldgraph's limit per search. `--rate` is requests per minute (default 30, at most 60).
- **Permission:** a seller's sold listings are kept only when **both** `ebay_api_storage_cleared` and `soldgraph_cleared` are true, as well as an active registration with permission recorded. Without both, `sold-sync` only counts. Non-eBay sellers (BALELE) are refused.
- **Resumable:** the position (`next_page`) is saved on `authorised_sellers.sold_sync_state` after every page. Run the same backfill again to carry on. A finished backfill isn't repeated.

**Record the clearance (staging SQL editor), per seller, once the review is done:**

```sql
update authorised_sellers
   set soldgraph_cleared = true,
       soldgraph_clearance_notes = '<where the review is recorded>'
 where platform = 'ebay' and platform_username = 'qualitypins4u';

insert into provider_budgets (provider, month, limit_credits, hard_stop)
values ('soldgraph_seller_images', to_char(now(), 'YYYY-MM'), 50, true)
on conflict (provider, month) do update set limit_credits = excluded.limit_credits;
```

### Pilot first (before any full backfill)

```
SOLDGRAPH_ENABLED=true SELLER_SOLD_SYNC_ENABLED=true node --env-file=<staging env file> scripts/seller-images.mjs sold-probe --seller qualitypins4u --countries uk,us
SOLDGRAPH_ENABLED=true SELLER_SOLD_SYNC_ENABLED=true node --env-file=<staging env file> scripts/seller-images.mjs sold-pilot --seller qualitypins4u --countries uk,us --max-pages 2 --max-credits 4 --out sold-pilot-qualitypins4u.json
```

- `sold-probe`: 1 page per country, nothing stored. Like every dry run, it still calls Soldgraph and is billed (1 credit per page). It prints row counts, how many are the seller's, and the row field names (`rowKeys`), which confirm Soldgraph's row shape.
- `sold-pilot`: a small backfill into staging (here 2 pages per country, at most 4 credits), then precheck, then a sample of 10 photos for resolution. The report has:
  - **listings:** rows, seller rows, other-seller rows dropped, lots;
  - **images:** share with a photo, resolution sample;
  - **duplicates:** already active, already sold in another marketplace, duplicate photos;
  - **catalogue:** precheck results and strong-match share;
  - **api:** credits used, why it stopped;
  - **projection:** full-backfill pages, credits, photos, and catalogue coverage.
- **Matching accuracy** needs the matcher: `queue --seller qualitypins4u --limit 50 --apply`, then the batch's Accuracy check in Admin → Bulk Image Matcher.
- Run the pilot for each seller (`dream499pins`, `mydpins`, `qualitypins4u`) and review the reports before a full backfill.

### Full backfill, then the recurring sync

```
... sold-sync --seller qualitypins4u --mode backfill --countries uk,us --max-credits 200 --apply
... sold-sync --all-enabled --mode incremental --max-credits 40 --apply
```

- **Backfill** resumes where it stopped.
- **Incremental** reads newest first and stops at the last checkpoint (`newest_sold_at` per country). The checkpoint only moves once a run has read down to it, so a stopped run misses nothing.
- **`--all-enabled`** covers every active eBay seller with `sold_sync_enabled = true`, sharing one `--max-credits`. Adding a seller needs no code change: `update authorised_sellers set sold_sync_enabled = true where …`.
- **Schedule:** run it with the same command from a scheduled job (for example weekly; Soldgraph holds about 90 days). No schedule is set up by this change.

## Promote confirmed matches to production

`scripts/promote-seller-matches.mjs` (#823) carries the matches you confirmed in the **staging** Bulk Image Matcher over to **production**, so you don't match or review them again.
- **What carries over:** the confirmation (seller photo → PinHunt pin). Staging and production give each Pin & Pop pin the same PinHunt id.
- **The photo:** the seller's *original*, exactly as the matcher saw it. The staging cleaned file never goes over: staging cleans in Pixian test mode, so it carries Pixian's test watermark.
- **In production:** each photo becomes a **confirmed** item in a new Bulk Image Matcher batch, "<seller> · promoted from staging <date>". It is cleaned there with live Pixian, and you publish it from the batch's **Publish** tab with the PinHunt watermark and the seller credit.
- **New pins made in the matcher:** a pin created with the staging matcher's **Create new pin** exists only in staging. `export` saves its catalogue record with the photo (only when the staging pin names that photo in `external_identifiers.bulkImageItemId`). `check` counts it as `readyNewPin` when production doesn't have the pin. `import` creates it in production first, with the same PinHunt id and details, and then imports the photo. If the photo fails, the new pin is removed again. A pin production already has is never changed.
- **It never publishes, never replaces a pin's existing photo, and uses no AI.**

**Before the first import (production, each a separate approval):**
- the Bulk Image Matcher migrations (076 bulk matcher, 086, 087) and the seller migrations 090, 092 and 095 (#822) applied in production;
- the production API running with `BULK_IMAGE_MATCHER_ENABLED=true` and live Pixian (`PIXIAN_TEST_MODE` unset);
- each seller registered in production (`register` against production is not supported by `seller-images.mjs`; insert the `authorised_sellers` row in the production SQL editor, copying the staging row's permission fields), with `allow_public_display`, `allow_modification` and, for eBay photos, `ebay_api_storage_cleared`;
- the eBay API licence sign-off for catalogue images recorded on launch blocker L2.

**Steps** (from `artifacts/api-server`). The folder holds the manifest and photos; keep it outside the repository.

```
# 1. Staging, read-only: export every confirmed seller match (optionally --seller qualitypins4u)
node --env-file=<staging settings file> scripts/promote-seller-matches.mjs export --out ~/pinhunt-promote

# 2. Production, read-only: what import would do
node --env-file=<production settings file> scripts/promote-seller-matches.mjs check --in ~/pinhunt-promote

# 3. Production: import (asks you to type the production project ref)
node --env-file=<production settings file> scripts/promote-seller-matches.mjs import --in ~/pinhunt-promote --confirmed-by <your production profile id> --apply
```

What `check` reports, per photo:

| Result | Meaning |
|---|---|
| `ready` | imported by step 3 |
| `pin_has_photo` | the pin already has a catalogue photo in production: skipped, never replaced |
| `pin_missing` | the pin isn't in production's catalogue (run the Pin & Pop sync, then check again) |
| `seller_not_registered`, `seller_not_active`, `seller_no_display_permission`, `seller_not_ebay_cleared`, `seller_unknown_permission_basis` | fix the seller's production row first (`permission_basis` must be `written_permission`, `licence` or `other`) |
| `seller_photo_exists` | production already has this seller photo linked to a matcher item, or rejected/removed: skipped |
| `already_promoted` | imported before (same original photo): re-running is safe |
| `duplicate_pin_in_manifest` | a second photo for a pin already being imported: only the first goes |
| `file_problem` | the saved photo is missing or changed: export again |

- `--confirmed-by` must be an admin profile in production. The production items record you as the confirmer, and their review notes name the staging item, the staging reviewer's profile id and the date.
- Production seller rows are insert-if-absent: an existing listing is never overwritten, and an existing photo row is only linked while it has no matcher item.
- `export` skips a confirmed match that has no recorded match method (`noMatchMethod` in its counts), and `check`/`import` refuse a manifest row without one (`no_match_method`). The method is never guessed.

**When a photo fails during `import`** (an upload, the matcher item, or the seller-credit link), everything the run made for that photo is undone, newest first:
1. the matcher item;
2. the uploaded original in `bulk-image-matcher`;
3. the seller photo row, if this run created it. If it can't be deleted, it's set to `rejected` instead, so it never queues;
4. the seller listing row, if this run created it.

Rows that were already in production before the run are never deleted or changed. A batch that ends with no imported photo is deleted.

**If an undo step fails too**, the run prints a WARNING, exits with an error, and lists what is left, by id or storage path, under these headings:
- `bulk items not deleted`;
- `bulk-image-matcher objects not removed`;
- `seller_photos not deleted or retired`;
- `seller_items not deleted`;
- `empty bulk batches not deleted`.

Clean those up before publishing.

**Rollback** (production SQL editor, by the ids the WARNING printed):
```sql
delete from bulk_image_items  where id in ('<item id>', ...);
delete from seller_photos     where id in ('<photo id>', ...) and bulk_item_id is null;
delete from seller_items      where id in ('<listing id>', ...);   -- also removes its photo rows
delete from bulk_image_batches where id in ('<batch id>', ...);   -- also removes its items
```
Storage objects are removed in the dashboard: Storage → `bulk-image-matcher` → the listed paths. To undo a whole successful import, delete its "promoted from staging" batch. Its items go with it, and their seller photo rows keep `bulk_item_id` null. Deleting a batch doesn't take published photos off their pins: do that first from the batch's **Published** tab (**Unpublish**).
- Then open **Admin → Bulk Image Matcher → the "promoted from staging" batch**. Cleaning starts when the batch is opened; publish from the Publish tab.
- **Production without an API server:** clean and publish the promoted batches from the terminal instead (same clean and publish code as Admin; never replaces a pin's existing photo):
  ```
  # read-only plan
  node --env-file=<production settings file> scripts/bulk-images-publish.mjs --production <ref>
  # clean (live Pixian) and publish; asks you to type the ref
  node --env-file=<production settings file> scripts/bulk-images-publish.mjs --production <ref> --apply --published-by <your production admin profile id>
  ```
  `--batch <id>` limits it to named batches; `--no-clean` publishes only photos already cleaned.
- Every run prints counts only.

## Another seller

No code changes needed:

1. `probe`, to verify the username;
2. add the seller to [Approved sellers](#approved-sellers);
3. `register`;
4. 3a or 3b;
5. 3c. Non-eBay retailers use `--platform direct` and `import-files`.

## Later: daily incremental sync

Designed, not built: `docs/research/authorised-seller-images/INCREMENTAL-SYNC.md`. Migration 090 and this script already record what it needs (`listed_at`, `images_signature`, per-seller sync checkpoint and switch), so the first import doesn't have to be redone.

## Drop folder (maintainer's phone or Mac)

`scripts/drop-folder.mjs` watches `iCloud Drive/PinHunt Drop/` and runs the archive route for you (staging only):

- `PinHunt photos/`: the maintainer's own photos, registered as the direct source `pinhunt` (basis `other`, credited "PinHunt").
- `Sellers/<name>/`: one folder per active seller allowed to display and modify their photos.
- `…/Boards/`: whole-board photos, sent to board scanning (needs the staging API with `BOARD_SCAN_ENABLED` and `BOARD_BENCH_EMAIL` / `_PASSWORD`; otherwise they wait).

Each new photo: HEIC → JPEG, `import-files` (unique name per content), `precheck`, `queue --include-non-pins` (dropped photos are pins, so the eBay title filter is skipped), then `bulk-images-process.mjs` for suggested matches. Originals move to `Done/<date>/` or `Problems/` with a note; `Activity log.txt` says what happened. Nothing is confirmed or published.

```
node --env-file=.env.staging scripts/drop-folder.mjs setup --apply      # folders (+ PinHunt source); re-run after registering a seller
node --env-file=.env.staging scripts/drop-folder.mjs run [--apply]      # one pass
node --env-file=.env.staging scripts/drop-folder.mjs install-agent --apply   # watch at login (LaunchAgent uk.pinhunt.drop-folder)
```
