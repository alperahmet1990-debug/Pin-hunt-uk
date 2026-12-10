# Admin Bulk Image Matcher

Upload a batch of individual pin photos → review suggested catalogue matches → confirm → clean with Pixian → publish approved photos as catalogue images.

**Status:** in production, on the API on Render. Off unless `BULK_IMAGE_MATCHER_ENABLED=true`.

## How it works

| Step | What happens | Where |
|---|---|---|
| Batch | App Creator records title, supplier, permission basis, licence and whether public display is allowed | `bulk_image_batches` |
| Upload | Drag-and-drop or choose photos. Each one is EXIF-rotated, stripped of metadata, capped at 2400 px and stored privately. The same file again is recognised and skipped | `bulk-image-matcher` bucket, `bulk_image_items` |
| Match (automatic) | Describe, then the board scanner's matching (`boardScan/match.ts` `matchCrop`): the catalogue search built for ~116k pins (character + specific word first), picture-index look-alikes when the index is on, AI rank top 5, then a comparison with every ranked candidate's reference picture (PinHunt photo, else the admin-only Pin & Pop reference; downloaded by the server), with the format-first rule. Unchecked suggestions are capped at 60%; a checked match under 40% is not identified. See `artifacts/api-server/scripts/BOARD-SCANNING.md` → Matching accuracy | `services/bulkImages/match.ts` |
| Check | A card per photo: the seller's photo beside the suggested pin, with plain reasons. Tick and say Yes, tap a suggestion, or **Find pin**. **One at a time** keeps the keyboard flow. See [The batch screen](#the-batch-screen) | `app/admin/bulk-images/[batchId].tsx`, `components/admin/BulkCheckPanel.tsx` |
| Clean (automatic) | Pixian runs only after a match is confirmed. The photo is first cropped to the main pin: the describe step returns its box at no extra cost, so neighbouring pins on a board are left out. The cleaned result is kept, so changing the match doesn't call Pixian again | `services/bulkImages/pipeline.ts` |
| Publish | Preview grid. Publish, change match, or **Crop & clean**: drag a box around the pin and only that area is cleaned again. Pins that already have a photo need an explicit "Replace it" | `services/bulkImages/publish.ts` |

**Confidence bands.** *Confident* only when a reference image confirmed the match (≥85 and ≥20 points ahead of the next candidate). *Possible* ≥50. *Uncertain* ≥25. Below 25 is *No match*. A pin with no reference image can never be *Confident*.

**Provenance.** Each published image is a `pin_images` row with `source = 'pinhunt_bulk_upload'` and `source_record_id = bulk item id`. The bulk item links to its batch, which holds the supplier, permission basis and licence. The bulk item also keeps any replaced image URL. Watermarking and the `pin-catalogue` path follow the contributed-photo rules.

**Pin & Pop.** Reference images are used only for internal matching and are shown only to the App Creator, labelled "admin only". They are never stored in these tables or this bucket, and never published.

**Pins photographed small** (e.g. on a table): when the describe step finds the pin filling under half the frame, matching uses the pin cut out of the full-size photo (10% margin, sized to 1280 px), not the whole frame. The look-alike search and the picture check then see the pin rather than mostly background. Close-ups are matched as they are. No extra AI calls. The photo's description records `matchedOnCrop: true`.

## The matcher home

Admin → **Bulk Image Matcher** (`app/admin/bulk-images/index.tsx`), top to bottom:

- **Needs you**: photos to check and problems across every open batch, each linking to its batch.
- **+ New batch**: opens the new-batch form (title, supplier, permission basis, licence, public display, optional sets).
- **Your batches**: one row per batch with a progress bar (done / working / needs you).
- **Live photos** card with three tiles: **Today**, **To check** (eBay additions waiting for a decision) and **Published**. Each opens [Live photos](#live-photos) on that filter.

Screenshots: [PR #1057](https://github.com/alperahmet1990-debug/Pin-hunt-uk/pull/1057).

## The batch screen

`app/admin/bulk-images/[batchId].tsx`, with the panels in `components/admin/Bulk*.tsx`.

**Header.** It shows "N of M done" and **Publish N**. While photos are still being matched, a strip says "Matching N more in the background · new ones appear here". Below it is one switch:

- **Check** (the default): photos with a suggestion.
- **Problems**:
  - no match (draft pins from the seller's listing, Find pin, Create new pin);
  - failed steps (**Retry** reruns only that step);
  - too-small photos (**Use anyway** or **Skip**);
  - skipped photos.
- **All**: every photo and where it is. Matching shows the queue. Cleaning and Ready to publish open the publish grid (**Publish**, **Change match**, **Crop & clean**).

**Check cards.**
- **The card:** the seller's photo sits beside the suggested pin, with two reasons instead of a percentage:
  - the picture check: *Picture matches*, *Picture: close*, *Picture: unsure* or *Not checked*;
  - the listing: *Listing agrees*, or what the listing says, e.g. *Listing says LE 300, 2019*.
- **Ticking and saying Yes:** tap a card to tick it, then **Yes to N ticked, then show more**. Unticked cards stay in Check. Ten cards show at a time.
- **Other suggestions:** the next two suggestions sit under the card. Tapping one uses it.
- **Find pin** opens a sheet with three ways to choose:
  - the suggested pin's whole set, with the pin that fits the listing outlined;
  - a search that starts from the listing title (words, a PHUK id or a pasted Pin & Pop link);
  - look-alikes by picture, on request (one picture search ≈ $0.0001).

  The sheet also offers **Create new pin**, **Fix crop**, **Skip photo** and **Flag**.
- **Zoom:** press and hold a photo to see both pictures as large as the screen allows. Releasing closes it.
- **Keys on web:** Y says Yes to the ticked cards, Space ticks, 1/2 use a suggestion, F opens Find pin.
- **Yes to all N** (green banner): sure matches that the seller's listing also agrees with (the auto-confirm count). It confirms exactly the photos it counted.
- **One at a time** (link in the header): each photo beside its best match. Enter says yes, 1–5 picks another candidate, N moves on, S skips, F flags, / searches. **Which pin is it?** is here (see below).

**Undo.** Every Yes is sent at once. A bar then shows "N confirmed · Undo" for 6 seconds, and Undo takes the Yes back on the server (`POST …/unconfirm`; [issue #1067](https://github.com/alperahmet1990-debug/Pin-hunt-uk/issues/1067), [PR #1070](https://github.com/alperahmet1990-debug/Pin-hunt-uk/pull/1070)). The photo returns to Check: as *suggested* if it has suggestions, otherwise *unmatched*. A photo can be undone until it is published, even once it is cleaned. A clean that finishes after the Undo keeps its file, so a later Yes doesn't call Pixian again. A published photo can't be undone, and the bar says so; take it down from Live photos instead.

Two Yeses are still held for the 6 seconds and sent when the bar closes (or when the page closes, with keepalive):
- drafts' **Yes, this**, because it deletes the draft pin;
- **Yes to all N** against an older server that doesn't return `eligibleIds`.

Screenshots: [PR #1058](https://github.com/alperahmet1990-debug/Pin-hunt-uk/pull/1058) (the screen) and [PR #1070](https://github.com/alperahmet1990-debug/Pin-hunt-uk/pull/1070) (the refused-Undo notice).

## Sets and the accuracy check (migration 086)

Both need `supabase/migrations/086_bulk_batch_stats.sql` (one `stats` column on `bulk_image_batches`). Without it, matching and review work as before. Naming a set, set learning and saving an accuracy report fail with a column error, and set learning only logs a warning.

- **Set (optional):** name the set the photos come from when creating a batch, or later with **Name the set** / **Change sets** on the batch page (at most 5, comma-separated). It's searched first for every photo, the way board scanning uses a board's sets, so pins titled only by character ("Lumière") are told apart. Changing the sets matches the photos not decided yet again.
- **Learned sets:** once **two** confirmed photos come from the same catalogue set (`pins.collection`), the batch learns it and matches its suggested and unmatched photos again with it first. One photo alone isn't enough, because batches can mix sets.
- **Accuracy check (N):** matches the batch's confirmed photos again (confirmed, cleaning, cleaned or published; at most 300), **without changing them**. It reports how often your pin came first and how often it was in the top 5, and lists the misses. It runs in the background, one check per batch at a time, and is saved on the batch (`stats.accuracy`). Cost: about 3 AI calls per photo.

**Limits** (security review of #762, migration 087):
- **Accuracy check:** one at a time on the server, and the same batch again only after 10 minutes.
- **Sets:** changes by hand at most once a minute per batch.
- **Re-matching:** a set change or a learned set re-matches at most 200 photos, oldest first.
- **Set input:** at most 2,000 characters or 20 entries, refused before it's processed.

## Correcting a match: Which pin is it?

In **One at a time**, **Which pin is it? Look-alikes & sets** opens the list below. On Check cards, **Find pin** does the same job.
- **Looks like your pin:** the 24 catalogue pins whose reference pictures look most like the photo. This needs the picture index (`PICTURE_INDEX_ENABLED`) and costs one Vertex call, about $0.0001, each time it's opened.
- **Browse a set:** the batch's sets and the sets of its suggestions, as chips. Tap one to see that set as a picture grid, 30 at a time (**Show more**). **Narrow** filters it, for example by a character.

Tap a picture to choose it, then **Use …**. The photo is confirmed as a manual pick (`match_method = manual_search`). Pictures are the catalogue photo, or else the admin-only Pin & Pop reference. The text search and the keyboard shortcuts still work.

## Cost controls

AI calls per photo: 2, or 3 when a reference image exists. Never one call per catalogue record. Pixian: one call per confirmed photo.

**Tokens.** Since the matcher moved to board scanning's matching, a photo sends up to 8 reference pictures at high detail and is prepared at 1280 px, so it uses several times the input tokens it did before (the code estimates about 765 input tokens per high-detail picture). Each batch's page shows "AI tokens used: N in / M out", summed over the photos that finished matching (a photo that failed before saving isn't counted). Typical tokens per photo: **to be filled in from production batches** (divide the batch total by its matched photos). `BULK_MATCH_DAILY_LIMIT` counts photos, not tokens, so it doesn't cap spend by itself; `BULK_AI_DAILY_CALLS` counts calls, not tokens either.

| Env var | Default | Meaning |
|---|---|---|
| `BULK_MATCH_CONCURRENCY` / `BULK_CLEAN_CONCURRENCY` | 2 / 2 | Parallel calls, server-wide |
| `BULK_MATCH_DAILY_LIMIT` / `BULK_CLEAN_DAILY_LIMIT` | 1500 / 1000 | Per rolling 24 h. Work pauses and the dashboard says so |
| `BULK_PIXIAN_MAX_PER_ITEM` | 4 | Clean-ups one photo may use. A failed or timed-out call counts |
| `BULK_AUTO_CROP` | true | Crop to the main pin before Pixian |
| `BULK_MIN_PIN_PX` | 480 | Smallest pin, in the photo's own pixels (its long side, from the describe step's box), that is cleaned. A published photo draws the pin about 970 px across, so a smaller pin is enlarged by more than 2× and looks soft. A smaller one stops before Pixian (no credit spent) in Problems under "Photo too small", with **Use anyway** or **Skip**. `0` turns the check off |
| `BULK_MAX_BATCH_ITEMS` | 1000 | Photos per batch |
| `BULK_AI_DAILY_CALLS` | 4500 | OpenAI calls per UTC day across every match: uploads, re-matches after a set change or a learned set, and accuracy checks. 3 are reserved per photo before matching (migration 087). When they run out, matching pauses ("Daily AI limit…") and an accuracy check stops early and says how many photos it didn't reach. If the budget can't be checked (087 not applied), matching pauses and says so |
| `BOARD_MAX_REFERENCES`, `BOARD_MAX_CANDIDATES`, `BOARD_MATCH_ALWAYS_COMPARE`, `BOARD_REFERENCE_DETAIL` | 8, 150, true, high | Matching settings, shared with board scanning (`BULK_MATCH_ALWAYS_COMPARE` and `BULK_MATCH_MAX_CANDIDATES` are no longer read) |
| `PICTURE_INDEX_ENABLED` | off | Picture-index look-alikes for each photo (Google Vertex AI, one call ≈ $0.0001). Same switch as board scanning |
| `OPENAI_BULK_MATCH_MODEL` | `gpt-6-luna` | The matcher's model (about half gpt-5.6-luna's price per token, 10 Dec 2026). No longer follows `OPENAI_SCAN_MODEL`: phone scans keep their own model. Set `gpt-5.6-luna` to go back |
| `OPENAI_BULK_SERVICE_TIER` | `flex` | OpenAI's cheaper, slower lane for the matcher's calls. A call flex can't take (no capacity, no answer within 60 s, or a server or connection error) is repeated at the normal tier, with the SDK's usual retry. That repeat isn't counted again by `BULK_AI_DAILY_CALLS`, so on a bad day a photo can use up to twice its reserved calls; if OpenAI refuses the option, the server stops sending it until restarted. `off` sends normal-tier calls only. Board scans and phone scans don't use it |

**Lean picture check.** When a seller photo's ranking is confident (85+, 20 points clear) and its top pick is the listing's best catalogue match, the picture check is shown the top two reference pictures, not up to 8 with look-alikes and listing siblings. The check still runs, so the match can still be confident and auto-confirmed. Every other photo, and every board scan, gets the full check.

## API notes

All routes are under `/api/admin/bulk-images` and need the App Creator (`routes/bulk-images.ts`).

- `POST /batches/:id/auto-confirm {apply?, onlyIds?}`:
  - Without `apply`, it counts sure matches that the listing agrees with and returns `eligible` and `eligibleIds`. The app keeps `eligibleIds` as the photos it showed.
  - With `apply: true` and `onlyIds` (1 to 5000 photo ids), it confirms only those photos, so ones matched since aren't confirmed unseen.
  - Bad `onlyIds` gets a 400.
- `POST /items/:id/unconfirm` and `POST /batches/:id/unconfirm {itemIds}`: Undo for a Yes (see [The batch screen](#the-batch-screen)).
  - Single photo: returns the new status, a 409 with the reason for a published photo, or a 404.
  - Batch form: returns `{undone, unchanged, refused}`.
- `GET /published`: on the All list's first page (`filter=all`, `offset=0`), it also returns `total`, the number of photos that went live. That's the count Live photos shows on **All**. If counting fails, the list still loads without it.

## Interruptions and retries

The database is the queue. Items are claimed with a conditional status update, so two processes can't take the same one. Opening a batch resumes work. Items stuck mid-step for more than 10 minutes go back to the start of that step. **Retry** on a failed item reruns only its failed stage: match, clean or publish. A photo stopped as too small isn't retried (it would stop again): **Use anyway** cleans it regardless, **Skip** sets it aside.

## Setting it up on an environment

Production (the API on Render) is already set up. These steps are for a new environment, such as staging, where trying a change first is wise.

1. **Migration.** Apply `supabase/migrations/076_bulk_image_matcher.sql` in that project's SQL editor. Run `supabase/verify/076_verify.sql` and expect `ALL 076 CHECKS PASSED`. Then run `notify pgrst, 'reload schema';`. Later migrations used here (086, 087, 115) are named in their sections.
2. **API env.** Set `BULK_IMAGE_MATCHER_ENABLED=true`, plus the OpenAI, Pixian and service-role keys, and restart the API. `PIXIAN_TEST_MODE=true` makes clean-ups free but watermarked, which suits a trial environment; production runs with it `false`.
3. **Reference images.** Matching is much stronger when candidates have a reference image. Check how many pins have one:
   `select count(*) from pin_images where source = 'pin_and_pop';`
   If the answer is close to 0, every match tops out at *Possible*. That still works, but expect more manual choosing.
4. **Try it.** In the web app (signed in as App Creator), go to **Admin → Bulk Image Matcher → + New batch**. Fill in the permission record, tick public display, drop in about 20 photos and check them. Note how often the right pin is first or in the top 5, and how many *Confident* matches are wrong (this should be 0). **Accuracy check** on the batch page reports the first two for you.

## Live photos

Admin → Bulk Image Matcher → **Live photos** (`app/admin/bulk-images/live.tsx`) is one screen for every matcher photo that is, or could be, on a pin page. It replaces four older screens. Open it from the **Live photos** card on the [matcher home](#the-matcher-home).

A switch at the top picks the view:

- **On pin pages**, with the filters **Today** (was Published today), **eBay, to check** (was Review eBay additions; see below), **Needs fixing** and **All** (were the two lists on Published photos).
- **Seller pull**: the old Seller photos screen, unchanged.

On both views, an eBay listing link opens in a new tab on web (`utils/openListingUrl.ts`; [issue #1068](https://github.com/alperahmet1990-debug/Pin-hunt-uk/issues/1068), [PR #1071](https://github.com/alperahmet1990-debug/Pin-hunt-uk/pull/1071)).

Every row has one primary action, such as **Open**, **Keep** or **Fix crop**. The others (**Take down**, **Publish new photo**, **Crop & clean again**, **Remove**, **Reject**, **Open batch**) sit under **More**.

Screenshots: [PR #1057](https://github.com/alperahmet1990-debug/Pin-hunt-uk/pull/1057).

The old addresses still work and redirect to Live photos:

| Old address | Opens |
|---|---|
| `/admin/bulk-images/published-today` | `/admin/bulk-images/live?filter=today` |
| `/admin/bulk-images/review` | `/admin/bulk-images/live?filter=ebay` |
| `/admin/bulk-images/published` | `/admin/bulk-images/live?filter=fix` |
| `/admin/bulk-images/seller-photos` | `/admin/bulk-images/live?view=seller` |

## Fixing published photos

Admin → Bulk Image Matcher → **Live photos** → **On pin pages** lists every matcher photo a pin page still shows, newest first. **Needs fixing** shows the ones flagged the same way as `supabase/verify/published-photo-recrop-audit.sql`: *Card or stand in frame* (cleaned with no crop to the pin), *Crop takes in the card* (box over 60% of the photo) and *Too small, looks soft* (pin under 480 px in the original). A photo being cropped and cleaned again also stays in **Needs fixing** (cleaning, new photo ready, or clean-up failed) until its new photo is published. **All** is for the rest, such as a crop that cuts off part of the pin, which has no flag.

- **Take down** (under **More**; pick a reason): the pin goes back to the photo it had before the matcher replaced it, or to no photo, so collectors are asked for the first one again. The `pin_images` row is marked `rejected` and the item `skipped` with the reason in its notes, so it can be reopened later. Nothing changes if the pin shows a different photo by then.
- **Fix crop** (the row's main button on a flagged photo; **Crop & clean again** under **More** otherwise): draw the box on the seller's original. It is cleaned again (one Pixian call, counted against `BULK_PIXIAN_MAX_PER_ITEM`) while the pin keeps the old photo. When the clean is ready, the card shows both side by side: **Publish new photo** (under **More**) puts it live at a new address (`bulk-<item>-<hash>.jpg`, so phones and the CDN don't keep the old one) and moves the same `pin_images` row to it. Batch **Publish all** also publishes these.
- A too-small photo stays soft however it is cropped: take it down, or wait for a sharper photo.

Picture-index entries (look-alike search) for a taken-down photo are left in place: the photo still shows the right pin.

## eBay, to check (migration 115)

Since 9 Dec 2026, bulk confirming and publishing are **paused**: the batch screen hides **Yes to all N**, One at a time's **Yes to all N confident** and **Publish all**, and says so on Check. The server refuses them (409 `automation_paused`), and `promote-seller-matches.mjs import --apply` and `bulk-images-publish.mjs --apply` stop before connecting. Counting sure matches, dry runs, ticked Yes, One at a time and single Publish still work. Set `BULK_AUTOMATION_ENABLED=true` on the API (and in the shell for the scripts) to lift the pause.

Admin → Bulk Image Matcher → **Live photos** → **On pin pages** → **eBay, to check** (was Review eBay additions):

- **Photos**: seller photos (any matcher item linked from `seller_photos`) that a pin page still shows, newest first, with the seller, the eBay listing and counts per seller. **Keep** keeps one and takes it out of the queue; it then shows as **Kept**. **Remove** (under **More**; pick a reason) takes it down exactly as **Take down** under Needs fixing does: the pin goes back to its earlier photo or to none. A removed photo can only be reopened in its batch.
- **Waiting to go live**: seller photos confirmed but never published. **Publish** one at a time (asks before replacing a photo the pin already has) or **Reject** it (under **More**).
- **New pins**: live pins made from a seller listing (`external_identifiers.sellerListingUrl`; drafts stay in their batch, under Problems). **Keep** confirms one (shown as **Kept**). **Remove** (under **More**) hides the pin (`is_searchable=false`, `catalogue_status='archived'`); collectors who own it still see it. **Undo** puts back exactly what it was.

Decisions are kept in `catalogue_addition_reviews` (service role only). Without migration 115 the screen says so and changes nothing.

## Picture index

Built and in use (migration 085, `services/pictureIndex/`). It holds Google Vertex AI image embeddings in pgvector, as an internal-only index: the Pin & Pop reference pictures, and each catalogue photo as it's published (matcher and seller publishes, `pictureIndex/queue.ts`, [issue #945](https://github.com/alperahmet1990-debug/Pin-hunt-uk/issues/945)). With `PICTURE_INDEX_ENABLED` on, matching adds the pins that look most like each photo to the text-search candidates, and **Which pin is it?** and **Find pin** show look-alikes. How to build and run it: `artifacts/api-server/scripts/BOARD-SCANNING.md` → Picture index.

**Licence:** the index stores derived embeddings of Pin & Pop's pictures (not the pictures themselves, which can't be rebuilt from them). That is only acceptable if the Pin & Pop licence allows storing derived embeddings of their images. If it doesn't, index PinHunt-owned photos only.

## Not done yet / next

- Possible later addition: keyboard shortcuts on the publish grid.
