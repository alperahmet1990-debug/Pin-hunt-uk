# Authorised seller image import: technical assessment

> **Superseded for implementation (29 Nov 2026)** by the simplified workflow in `artifacts/api-server/scripts/SELLER-IMAGES.md` (migration 089: three tables instead of four; publishing reuses the bulk matcher's own provenance). The terms analysis in §6 still applies.

**Status:** read-only assessment, 29 Nov 2026. No production change, no migration, no API calls to eBay or Soldgraph, no downloads.
**First seller:** eBay store `disneypinlocators23`, about 8,500 active listings. Written permission was given through eBay messaging. A request for their historical photo archive is still open.
**Goal:** one reusable capability. Adding the next seller should mean registering them and recording their permission, with no new integration.

> **Verification caveat.** This container could not reach `developer.ebay.com` or `soldgraph.com` (DNS blocked by the session network policy). The eBay facts below come from search-engine extracts of eBay's own pages plus the existing code. Items marked **[verify]** must be checked against the live docs, or by the probe in §9, before they are relied on. Nothing here is legal advice. §6 lists the questions for a human or legal review.

---

## 0. Summary

| Question | Short answer |
|---|---|
| 1. Browse API + `sellers` filter | Works with our existing app token and the code shape in `services/ebay.ts`. A seller-scoped `item_summary/search` returns that store's **active** listings. It needs `q` or `category_ids` alongside the filter **[verify]**. 8,500 listings is about 43 pages of 200. |
| 2. Pagination, limits, images | `limit` up to 200, `offset` up to 9,999, at most **10,000 results per query**. Partition by category or price above that. Browse default quota is **5,000 calls/day per app**, shared with valuation. Primary image plus `additionalImages[]` (full gallery via `getItem`/`getItems`). `i.ebayimg.com` serves up to **1600 px** with the `s-l1600` suffix, already used in `ebay-image-dryrun.ts`. |
| 3. Soldgraph seller retrieval | **No usable seller filter found.** Our recorded responses show keyword search only, one `image` thumbnail (`s-l500`) and a free-text `seller_text`. It is also a scraper with no marketplace licence (`docs/market-data/RIGHTS.md` §1). **Not suitable as an image source.** |
| 4. Seller-authorised historical photos | Only partly. With the seller's OAuth consent, Trading `GetSellerList` returns their listings by end-time windows of at most 120 days, including `PictureDetails.PictureURL`. eBay only keeps ended listings for a limited time (≈90 days **[verify]**). **The real historical archive has to come from the seller's own files.** That is also the cleanest legal route (§6). |
| 5. Reuse | Yes, about 80%. The bulk image matcher (076/086/087) already does matching, Pin & Pop reference comparison, picture-index look-alikes, Pixian, admin review, provenance and publishing. A seller import becomes **a new way of filling a bulk batch**, plus the listing title as a matching hint. |
| 6. Deduplication | Five layers, mostly free before any download: listing id → eBay image key → sha256 → perceptual hash → "pin already has an approved image" (§5). |
| 7. Permissions and provenance | New registry: `authorised_sellers`, versioned `seller_permissions`, `seller_listings`, `seller_listing_images`. One `catalogue_sources` row per seller, so attribution and public-display gating stay source-driven, as 037 intended (§7). |

**Recommendation.** Treat this as two separate approvals that both have to pass: **seller copyright licence** and **eBay API licence** (§6). The lowest-risk route that also scales: ask each seller for their original photo files. Ingest them through the existing bulk upload, with a seller permission record attached. Use the eBay API only as a **metadata index** (which listings exist, their titles, item ids, which photos belong together) that guides matching. Whether PinHunt may copy images retrieved *through the API* into its own storage depends on the eBay licence review. That review is already open as launch blocker L2.

---

## 1. Browse API with the `sellers` filter

**What exists.** `artifacts/api-server/src/services/ebay.ts` has a client-credentials token (cached, scope `https://api.ebay.com/oauth/api_scope`) and `searchListings()`. That function calls `GET /buy/browse/v1/item_summary/search` with `q`, `limit`, a `buyingOptions:{FIXED_PRICE},itemLocationCountry:…` filter and `X-EBAY-C-MARKETPLACE-ID`. Valuation v1 and the `ebay_browse:*` adapter both call it.

**Seller-scoped query (proposed, not built):**

```
GET /buy/browse/v1/item_summary/search
    ?category_ids=<Disney pins leaf category>   # or q=pin  [verify which is required]
    &filter=sellers:{disneypinlocators23}
    &limit=200&offset=0
    &fieldgroups=EXTENDED                       # [verify] whether it adds anything useful here
X-EBAY-C-MARKETPLACE-ID: EBAY_GB                # the store's home site [verify GB vs US]
```

- The username must match exactly. A community thread shows `total: 0` from a misspelt or de-hyphenated seller name. The probe (§9) should check `total` first.
- **Do not** carry over the valuation filters (`FIXED_PRICE`, `itemLocationCountry`). For images, every listing format and location is wanted.
- Results are **active listings only**. Browse has no ended or sold items.
- **Keep it separate from valuation.** Add a new module (`services/sellerImages/ebaySource.ts`). It should share only the token helper: export `getAccessToken` from `ebay.ts` without changing its behaviour. It must not call `searchListings`, write to `market_*`, `pin_market_estimates` or `ebay_listing_snapshots`, or store prices.

## 2. Pagination, limits, resolution and extra photos

| Topic | Finding | Impact for 8,500 listings |
|---|---|---|
| Page size | `limit` 1–200 | ~43 search calls |
| Offset | 0–9,999, a multiple of `limit`; error 12515 otherwise | Fine below 10k |
| Results cap | 10,000 per query | A store that grows past 10k must be split by `category_ids`, price bands or `itemEndDate`/newly-listed windows. Build the splitting in from the start, since several target retailers are large |
| Daily quota | Browse: **5,000 calls/day** for all methods except `getItems` (which has its own 5,000). Higher limits need eBay's Application Growth Check | **Shared with valuation and "Check price" on the same keyset.** Give the importer its own daily cap (e.g. 500 by default) so it can never starve valuation |
| Gallery | `item_summary` returns `image` and, per the schema, `additionalImages` and `thumbnailImages` **[verify presence in search results]**. `getItem` and `getItems` return `image.imageUrl` plus `additionalImages[].imageUrl` | `getItems` takes up to 20 ids per call → ~425 calls for the full gallery of 8,500 |
| Resolution | URLs look like `https://i.ebayimg.com/images/g/<key>/s-l500.jpg`. Swapping the size token to `s-l1600` gives the largest standard rendition, as `ebay-image-dryrun.ts:603` already does. Originals above 1600 px are not exposed | 1600 px is enough: the bulk pipeline caps at 2400 and Pixian works well at that size |
| Freshness | The API licence caps displayed listing data at 6 h old and other eBay Content at 24 h old, and requires deletion when it leaves eBay (§6) | Matters only if images are kept *as eBay Content* |

**Estimated API spend for the first seller:** ~43 search + ~425 `getItems` ≈ **470 calls**, free within quota. Spread them over a day or two under a 500/day cap. The costs that matter are downstream: AI matching and Pixian (§4).

## 3. Soldgraph

- What we know from our own client and fixtures (`services/soldgraph/client.ts`, `__fixtures__/soldgraph/ebay-sold-uk-live-shape.json`):
  - The routes are keyword searches (`ebay/sold?q=…`) at 1 credit per page.
  - A page holds up to 200 rows (40 by default), with cursor pagination.
  - Each row has **one `image`** (an `s-l500` search thumbnail) and **`seller_text`** as scraped free text, e.g. `"NAME (123) 99.9%"`.
  - The adapters deliberately drop both fields (#403).
- No seller parameter appears in our code, fixtures or the public summaries found **[verify against `soldgraph.com/openapi.json`]**. Seller-specific retrieval would mean keyword searches post-filtered on `seller_text`. That is incomplete, costs credits, and is fragile.
- Soldgraph scrapes eBay pages and holds no marketplace licence (`RIGHTS.md` §1, §2). Images obtained through it would carry *both* the eBay-terms question and the absence of any API licence.
- **Recommendation:** do not use Soldgraph for catalogue images. At most, it could later help a seller find old item ids for their own archive. Not needed now.

## 4. Seller-authorised access to historical photos

| Route | What it gives | Limits |
|---|---|---|
| Trading `GetSellerList` with the **seller's OAuth user token** (seller signs in via eBay consent) | The seller's own listings, active and recently ended, including `PictureDetails.PictureURL` at `DetailLevel=ReturnAll` / `GranularityLevel=Fine` **[verify]** | Each `StartTime`/`EndTime` window must be **< 120 days** (chain windows). 300 calls / 15 s per seller. Ended listings are only kept by eBay for a limited period (≈90 days **[verify]**) |
| Sell Feed API (`LMS_ACTIVE_INVENTORY_REPORT`) with a user token | Bulk file of active inventory | Active only; image fields **[verify]**. Little gain over Browse |
| Sell Inventory API | Images for Inventory-API-created listings only | Most stores list through Seller Hub or third-party tools, so coverage is partial |
| Marketplace Insights (sold items) | Sold-item data | Restricted API; access not granted to PinHunt. Not for images |
| **The seller's own photo files** | Original resolution, full history, no eBay intermediary | Needs the seller to export or share files. Item ids only if their filenames or tooling keep them |

**Conclusion.** No eBay API gives a multi-year photo history. Seller OAuth adds roughly the last few months of ended listings, at the cost of building and securing a user-token flow (refresh-token storage and revocation) for each seller. **Recommendation:** for history, ask each seller for their archive. Ingest it through the existing bulk upload, which already exists and scales to any retailer. Build the seller-OAuth route only if a seller cannot export files and recent ended listings are valuable enough to justify it.

## 5. Reusing the existing pipeline, and deduplication

### What is reused as-is

| Existing piece | Role in seller import |
|---|---|
| `bulk_image_batches` / `bulk_image_items` (076), the DB-as-queue, claims, retry, stale release | One batch per seller import run. Each downloaded primary photo becomes an item |
| Upload normalisation in `routes/bulk-images.ts` (EXIF rotate, metadata strip, 2400 px cap, sha256, private bucket) | Factor out into a shared `ingestPhoto(buffer, batch, meta)`. The HTTP route and the seller importer both call it |
| Matching (`bulkImages/match.ts` → `boardScan/match.ts` `matchCrop`): describe, text candidates, picture-index look-alikes (085), AI rank, reference comparison against Pin & Pop (042) or PinHunt photos, confidence bands | Unchanged. **New input:** the listing title as a *hint* that narrows candidates. It is not trusted on its own (lesson in `pinhunt-images.md`: generic names, sibling pins) |
| Set learning and the accuracy check (086) | Seller stores are often organised by set. Learned sets help a lot |
| Pixian after confirmation, kept cleaned file, per-item cap, auto-crop (`pixian.ts`, `pipeline.ts`) | Unchanged |
| Admin review UI (`app/admin/bulk-images/[batchId].tsx`) | Add a panel with the listing title, a link to the listing and the other gallery photos. These help pick the clearest front shot, and a back image later |
| `publish.ts` (watermark, `pin-catalogue` bucket, `pin_images` provenance, "Replace it" guard) | Make `source` a parameter instead of the constant `BULK_SOURCE`, and refuse publishing unless the batch's seller permission is active and allows public display |
| AI budget (087), `BULK_*` caps | Unchanged. Add an importer-level cap on photos queued per day |

**Cost at the current defaults:** 2–3 AI calls per photo and `BULK_AI_DAILY_CALLS=4500` give about 1,500 photos a day. Pixian costs one call per confirmed photo. The filtering below should reduce the number of photos queued well below 8,500.

### Deduplication: cheapest first, mostly before any download

1. **Listing:** unique `(seller_id, platform_item_id)`. Re-running the importer only adds new or changed listings (compare `itemEndDate` or the image list). Relists get new item ids, so layers 2–4 catch them.
2. **eBay image key:** the `/images/g/<key>/` segment identifies an uploaded picture across sizes and across relists that reuse the same photo. Unique `(seller_id, image_key)` **[verify stability on probe]**. No download needed.
3. **Exact bytes:** sha256 of the 1600 px download. This already exists as `bulk_image_items.original_sha256`, unique per batch. Make it unique per seller too.
4. **Near-duplicates:** a 64-bit perceptual hash (dHash via `sharp`; no new dependency, no API cost), checked by Hamming distance ≤ 6 against the seller's earlier photos. This catches re-crops, re-compressions and the same photo on several listings. Optionally, the picture-index embedding (085) gives a semantic check at about $0.0001 per photo.
5. **Pin already covered:** before queuing a photo, take the title hint's top candidates. Skip, or mark `skipped_pin_has_image`, when **every** plausible candidate already has an **approved, publicly displayable** `pin_images` row from a rights-cleared source. Re-check at publish time: `publish.ts` already refuses to replace without "Replace it".
   - **Caveat:** filter on `pin_images` / `pins.image_url`, never on the stale `needs_front_image` flags (`pinhunt-images.md`).
   - **Caveat:** images applied earlier by `ebay-image-dryrun.ts` sit in `pins.image_url` as hotlinked eBay URLs. Their `pin_images` rows have no `source` and say "Temporary fallback image from eBay listing". Treat these as **not covered**: they are replacement candidates, not approved images. (Separately, those rows have no recorded seller permission. They should be audited.)
6. **Listing shape:** lots, multi-pin boards, "choose your pin" variation listings and stock or official Disney artwork are flagged, not auto-queued. Boards can go to board scanning (083) later.

**Download policy:** fetch **only the primary image** at discovery. Fetch extra gallery photos only when the reviewer opens them, or when the primary is unusable. This cuts bandwidth and stored copies by roughly 3–6×.

## 6. Two separate approvals: seller copyright and eBay API terms

Both must hold. Neither replaces the other.

### A. Seller copyright licence (the seller grants it)

- Sellers keep ownership of their photos. eBay's User Agreement takes a licence from them, not ownership **[verify current UK User Agreement wording]**. The seller can license PinHunt directly.
- **A seller can only license photos they took.** Many pin listings reuse official Disney photography, other sellers' photos or stock images. The permission record should include the seller's confirmation that the photos are their own, and review should flag obvious stock or official artwork.
- The permission should name explicitly:
  - which photos (active listings, historical archive, future listings);
  - the uses: public display in the app; **modification** (background removal, cropping, the PinHunt watermark); use as matching references and in derived **embeddings**; AI processing;
  - whether it is perpetual or revocable, and what happens on revocation (unpublish, keep, or keep until replaced);
  - attribution wording;
  - territory;
  - whether PinHunt may sublicense or show the photos on future web and share pages.
- An eBay message thread is good evidence. Record a pointer to it: the message id, and where a screenshot is held. Don't commit personal contact details (the same rule as `collectible-pintrader-rights.md`). Before scaling to other retailers, a one-page standard permission template the seller replies "I agree" to would make every seller's scope identical and machine-recordable.

### B. eBay API licence (eBay grants it, and a seller cannot)

- The API License Agreement defines **eBay Content** to include images retrieved from eBay. It excludes information "lawfully obtained independent of eBay".
- It permits specific "Authorized Uses", plus **limited intermediate copies, deleted when no longer needed**.
- It sets freshness caps of 6 h for listing data and 24 h for other content, requires deletion when content is no longer public on eBay, and requires destroying copies within 10 days of termination.
- Public displays must keep eBay content visually separate. The current version adds restrictions on AI use.
- Read plainly, **copying listing photos retrieved through the Browse API into a permanent PinHunt catalogue, unrelated to eBay transactions, is not an obvious Authorized Use, whatever the seller has agreed.** That needs legal review or a written answer from eBay Developer Support.
- Open question for the reviewer: does a seller's direct licence, together with the "obtained independent of eBay" exclusion, cover photos *the seller sends us themselves*? Very likely yes, since those were never retrieved from eBay. And does it cover API-retrieved copies of the *same* photos? Unclear.
- **Practical split this design supports:**
  - **Route 1, recommended:** photo files come from the seller → the existing bulk upload → this is not eBay Content.
  - **Route 2:** the API supplies only metadata (item id, title, gallery grouping, the image key used for dedupe) to organise and match the seller's own files. Brief, deleted intermediate copies are used only if the review allows it.
  - **Route 3, only after a positive review:** API-downloaded images become permanent catalogue images.
- This extends launch blocker **L2** (`docs/release/LAUNCH-BLOCKERS.md`: eBay API licence review). Add "catalogue image use" to its scope.
- Also check:
  - the production keyset is active (the deletion-endpoint verification in `ebay-integration.md`);
  - the Growth Check, if the importer's volume would ever approach the shared 5,000/day.

**Never hotlink `i.ebayimg.com` in the public catalogue.** URLs die when listings end, it ties display to eBay's terms, and it bypasses Pixian and the watermark. `ebay-image-dryrun.ts` does this today (`applyCandidateImage`), and that is a precedent **not** to reuse.

## 7. Proposed data model (draft for review, not a migration)

Additive only, admin-read RLS, writes through the service role. This is the same pattern as 076.

```
authorised_sellers
  id uuid pk, platform text ('ebay' | 'shopify' | 'website' | 'direct'),
  marketplace text null ('EBAY_GB'…), platform_username text, platform_user_id text null,
  display_name text, catalogue_source_id text → catalogue_sources(id)   -- one per seller
  status text ('pending' | 'active' | 'suspended' | 'revoked'),
  daily_call_cap int, notes, created_by, created_at, updated_at
  unique (platform, marketplace, platform_username)

seller_permissions            -- versioned; never edited in place, superseded
  id uuid pk, seller_id → authorised_sellers,
  granted_at timestamptz, evidence_channel ('ebay_message' | 'email' | 'signed_form'),
  evidence_reference text (e.g. eBay message id), evidence_location text (where the screenshot is held, no PII),
  scope_active_listings bool, scope_historical_archive bool, scope_future_listings bool,
  allow_public_display bool, allow_modification bool, allow_watermark bool,
  allow_matching_reference bool, allow_embeddings bool,
  ownership_confirmed bool,           -- seller confirmed the photos are their own
  attribution_required bool, attribution_text text,
  revocable bool, expires_at null, revoked_at null, revocation_effect ('unpublish' | 'retain'),
  ebay_terms_route ('seller_files' | 'api_metadata_only' | 'api_images'),  -- §6 B decision
  recorded_by, recorded_at, supersedes uuid null

seller_listings               -- metadata only; no prices (kept apart from valuation)
  id, seller_id, platform_item_id, legacy_item_id, title, listing_url, category_id,
  first_seen_at, last_seen_at, listing_state ('active' | 'ended' | 'unknown'),
  unique (seller_id, platform_item_id)

seller_listing_images
  id, listing_id, seller_id, position int, image_key text, source_url text,
  sha256 text null, phash bigint null, width, height,
  state ('discovered' | 'downloaded' | 'queued' | 'skipped_duplicate' | 'skipped_pin_has_image'
         | 'skipped_shape' | 'published' | 'rejected'),
  bulk_item_id → bulk_image_items null, permission_id → seller_permissions,
  unique (seller_id, image_key), index (seller_id, phash)

bulk_image_batches  + seller_permission_id uuid null → seller_permissions
bulk_image_items    + seller_listing_image_id uuid null
```

**Provenance chain for every published photo:** `pin_images.source` = the seller's `catalogue_sources` row (e.g. `seller_ebay_disneypinlocators23`), with its own `public_display_allowed` and `attribution_text`. Then `source_record_id` = bulk item id → `seller_listing_images` (item id, position, image key, hashes) → `seller_permissions` version that was active at import.

- **Revocation:** set the permission's `revoked_at` → `select … from pin_images where source = '<seller source>'` → unpublish in bulk.
- **Attribution:** read from `catalogue_sources`, as the 037 design intended.
- **Seller-file imports** (Route 1) use the same tables. `seller_listings` / `seller_listing_images` are filled from the file manifest (item id from the filename when available).

**Eligibility rule, enforced server-side at three points:** discovery, queuing and publish. The seller must be `active`, and the latest permission must be unrevoked, unexpired, have the relevant scope and `allow_public_display`, and have an `ebay_terms_route` that allows the operation. API image download, for example, needs `api_images`. Anything else returns 403. `SELLER_IMAGE_IMPORT_ENABLED` (default off) gates the whole feature, as `BULK_IMAGE_MATCHER_ENABLED` does.

## 8. Scalable seller registry: no new integration per seller

```
SellerSourceAdapter
  platform: 'ebay' | 'files' | …
  listItems(seller, cursor) → { items: [{ itemId, title, url, images: [{ key, url, position }] }], next }
  fetchImage(url) → Buffer             // only when the permission route allows it
```

- **`ebay` adapter:** Browse `sellers:{username}` with category partitioning past 10k, then `getItems` in batches of 20. Each adapter run has its own call cap and usage log, separate from `soldgraph_usage` and the market tables.
- **`files` adapter:** a manifest plus files uploaded through the existing bulk upload (zip or folder drop). This covers archives, non-eBay retailers and Shopify exports, with no new API.
- **Adding a seller:**
  1. admin screen → add seller (platform and username);
  2. record the permission (form fields as in §7, plus the evidence pointer);
  3. a `catalogue_sources` row is created automatically;
  4. "Discover" (metadata only, capped);
  5. "Queue N photos" → a normal bulk batch → the existing review and publish.

## 9. Proposed next steps (each needs your go-ahead)

1. **No code.** Legal or terms review of §6 B, and add "catalogue images" to L2. Send the seller a short standard permission confirmation covering the §6 A list, and ask whether they can export original files.
2. **Read-only probe, staging keyset, ≤ 5 API calls, no downloads.**
   - One seller-filtered search with `limit=200`: record `total`, and whether `additionalImages` is present in summaries.
   - One `getItems` for 20 ids: record the gallery size distribution.
   - Check whether image keys repeat across listings.
   - Output a JSON report to a scratch location. Nothing is written to the database.
   I can write this script for your review; it would not be run by an agent without your approval.
3. **Draft migration** (§7) for staging, never applied by an agent. Factor `ingestPhoto` and the parameterised publish `source` out of the bulk matcher, with tests.
4. **Pilot:** 50 listings → bulk batch → review with `PIXIAN_TEST_MODE=true`. Measure top-1 and top-5 accuracy, how often the title hint helps, and duplicate and skip rates.
5. **Scale** to the full store under the daily caps, only after steps 1 and 4 pass.

## 10. Risks and open questions

- **eBay licence** (§6 B) is the deciding risk for any API-retrieved image. Route 1 (seller files) avoids it.
- **Photos the seller doesn't own** (official or stock images): the ownership confirmation and the review flag cover it.
- **Seller watermarks or logos on photos:** Pixian removes backgrounds, not overlays. Reviewers should reject or crop them. Check whether the permission allows covering them.
- **Shared Browse quota** with valuation: separate cap; quota alerts.
- **Existing hotlinked eBay images** from `ebay-image-dryrun.ts` have no permission record. Audit them and consider replacing them with authorised seller photos.
- **Pin & Pop references** stay admin-only in matching (042 constraint). Seller photos must not be stored as `pin_and_pop`, and P&P images must never be published.
- **Embeddings of seller photos** in the picture index: only if `allow_embeddings` is set.
- **Planned Pin & Pop catalogue integration:** this design adds images to existing catalogue pins only. It never creates pins or a parallel catalogue. Unmatched listings stay unmatched, or go to the existing submission and research flow.

## Sources

- eBay Browse `item_summary/search`: https://developer.ebay.com/api-docs/buy/browse/resources/item_summary/methods/search
- eBay Browse `getItem` / `getItems`: https://developer.ebay.com/api-docs/buy/browse/resources/item/methods/getItem, https://developer.ebay.com/api-docs/buy/browse/resources/item/methods/getItems
- eBay API call limits: https://developer.ebay.com/develop/get-started/api-call-limits
- eBay Trading `GetSellerList`: https://developer.ebay.com/Devzone/XML/Docs/Reference/ebay/GetSellerList.html, KB 210: https://developer.ebay.com/support/knowledge-base/210
- eBay API License Agreement: https://developer.ebay.com/join/api-license-agreement
- Browse seller-filter username issue: https://community.ebay.com/t5/Traditional-APIs-Search/Could-not-find-items-in-item-summary-search-with-filter-on/m-p/34501984
- Soldgraph public summaries: https://soldgraph.com/, https://github.com/soldgraph/soldgraph-examples, https://glama.ai/mcp/connectors/io.github.soldgraph/soldgraph/tools/ebay_sold
- In-repo: `services/ebay.ts`, `services/ebay-image-dryrun.ts`, `services/soldgraph/*`, `services/bulkImages/*`, `routes/bulk-images.ts`, migrations 037/042/053/076/085/086/087, `docs/admin/BULK-IMAGE-MATCHER.md`, `docs/market-data/RIGHTS.md`, `docs/release/LAUNCH-BLOCKERS.md`, `.agents/memory/{ebay-integration,pinhunt-images,bulk-image-matcher,collectible-pintrader-rights}.md`
