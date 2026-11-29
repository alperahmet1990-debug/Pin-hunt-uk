# Authorised seller images (staging)

This gets an authorised seller's photos and pin information into a private staging repository. From there you send chosen batches to the **existing** Bulk Image Matcher (`docs/admin/BULK-IMAGE-MATCHER.md`), which handles matching, review, Pixian and publishing.

- **Run by:** the maintainer, on their own machine, against **staging** (the staging guard refuses anything else). Agents never run it.
- **Default:** every command is a dry run until you add `--apply`.
- **First seller:** eBay `disneypinlocators23`.

| Piece | Where |
|---|---|
| Repository tables + private bucket | `supabase/migrations/089_authorised_seller_images.sql` (draft, staging, applied by hand) |
| CLI | `scripts/seller-images.mjs` |
| Logic + tests | `scripts/lib/seller-images.mjs`, `scripts/lib/seller-images.test.mjs` |
| Matcher hint (listing title + attributes) | `src/services/bulkImages/match.ts` (`MatchHint`), `pipeline.ts` |

Kept apart from valuation: no prices are kept, and nothing writes to `market_*`, `pin_market_estimates` or `ebay_listing_snapshots`. eBay calls share the app's Browse quota (5,000/day), so every command has a call budget (`--max-calls`, at most 1,000).

## Probe results: disneypinlocators23 (29 Nov 2026)

- **Active listings:** about 8,420–8,440 reachable through Browse (category 1, EBAY_GB). Under the 10,000 cap, so no category split is needed.
- **`getItem`:** works. It returns several photos per listing (4 in the sample), item specifics (5 in the sample), `itemCreationDate`, and a near-empty description (16 characters). Titles and item specifics carry the information.
- **`getItems`:** restricted for this app (403 `1100 Access denied`). `details` falls back to `getItem`: about 8,430 calls, spread over days under `--max-calls`, or ask eBay for `getItems` access (about 425 calls).
- **Photo sizes:** summaries give 225 px thumbnails; photos are fetched at 1600 px.
- **Soldgraph:** `sellerFilterSupported: false`. Seller-specific sold history isn't retrievable there, and no keyword workaround is built.
- **Keys:** the probe needs production eBay keys. `.env.staging` sets `EBAY_ENVIRONMENT=sandbox`, so run eBay commands with `EBAY_ENVIRONMENT=production` in front, which doesn't change the file.

**Still needed:** sold and historical photos must come from the seller (archive plus Seller Hub exports). Keeping anything from the eBay API needs the API-terms review recorded on the seller's row.

## What is retrievable, and what blocks it

| Source | Retrievable? | Blocker |
|---|---|---|
| Active eBay listings (Browse, `sellers:{…}` filter) | **Yes.** Count, titles, main and extra photos, item specifics and descriptions. The exact numbers come from `probe` (step 1) | Up to 10,000 per category query; `discover` splits by sub-category past that. **Keeping** any of it needs the eBay API-terms review (below) |
| Sold / ended eBay listings | **No** | The Browse API only returns active listings. Soldgraph has no seller filter (`probe-soldgraph` checks its published API description; no keyword workaround is built). The Trading API `GetSellerList` needs the seller to sign in to eBay with our app and only reaches recently ended listings (windows under 120 days) |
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
node --env-file=.env.staging scripts/seller-images.mjs queue --seller disneypinlocators23 --limit 50 [--set "Summer Fun"] [--positions 0] [--apply]
```

- **What it creates:** one ordinary bulk batch, at most 500 photos. Supplier, permission basis and public display come from the seller's record.
- **What each photo carries:**
  - `description.hint`: the listing title, characters, pin name, LE size, park and set/series;
  - its caption (`original_filename`): `eBay <item id> · <title>`.
- **What it skips:**
  - listings that look like lots or "choose your pin" (`--include-lots` to override);
  - photos whose bytes are already in the matcher;
  - near-duplicate photos, already marked `duplicate` when stored.
- **Nothing is matched here.** Matching starts when you open the batch in **Admin → Bulk Image Matcher**. The usual daily AI and Pixian limits apply.

**In the matcher,** the hint adds the seller's characters, words and sets to the catalogue search, and gives the title to the ranking as a clue. The photo still decides: the hint can't make a match *confident* without the reference-picture check.

If the confident match **already has a catalogue photo**, the item is **set aside** (`skipped`, with a note; Reopen to override). Hotlinked eBay fallback images don't count as catalogue photos.

Nothing is published without your review. Replacing an existing photo still needs "Replace it".

## Provenance

`pin_images` (`source = 'pinhunt_bulk_upload'`, `source_record_id` = bulk item) → `seller_photos.bulk_item_id` → `seller_items` (listing id, original title, description and item specifics, extracted attributes, `extractor_version`) → `authorised_sellers` (permission and evidence; eBay terms review).

The original photo stays in the private `seller-archive` bucket, so attributes can be re-extracted and photos re-queued later.

## Another seller

Run `register` with the new seller, then 3a or 3b. No code changes. Non-eBay retailers use `--platform direct` and `import-files`.

## Later: daily incremental sync

Designed, not built: `docs/research/authorised-seller-images/INCREMENTAL-SYNC.md`. Migration 089 and this script already record what it needs (`listed_at`, `images_signature`, per-seller sync checkpoint and switch), so the first import doesn't have to be redone.
