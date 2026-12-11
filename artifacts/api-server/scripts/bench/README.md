# Scan bench: photo intake

Turns a folder of phone photos into a benchmark set for the pin scan
(design: `docs/launch-audit/19b-benchmark-design.md`). The intake only
prepares photos. It doesn't scan anything or call any AI.

## Maintainer workflow (5 steps)

1. **Make a private folder** outside the repo, for example
   `~/PinHunt-Private/scan-bench/pilot/` (or an iCloud Drive folder you can
   reach from the phone's Files app).
2. **Take the photos and drop them in.** AirDrop or save them from Photos into
   that folder. One pin per photo, real phone photos only, never catalogue
   pictures.
3. **Name each photo after its pin**, in Finder or Files:
   - `PHUK-00012345.jpg` for the pin's PinHunt id,
   - `PHUK-00012345_2.jpg`, `PHUK-00012345_hand.jpg` and so on for more photos
     of the same pin (anything after `_` is free text),
   - `UNKNOWN_<anything>.jpg` for a pin that isn't in the catalogue.

   HEIC, JPEG, PNG and WebP all work. Optional: a `labels.csv` in the same
   folder to add tags or fix a name (see below).
4. **Run one command** from `artifacts/api-server`:

   ```sh
   node scripts/bench/intake.mjs ~/PinHunt-Private/scan-bench/pilot
   ```

   To check the ids against the real catalogue and tag segments
   automatically, add `--catalogue production` and load the production env
   file. This is read-only (see "Catalogue lookups" below):

   ```sh
   node --env-file=.env.production scripts/bench/intake.mjs ~/PinHunt-Private/scan-bench/pilot --catalogue production
   ```
5. **Open the contact sheet** it prints, `…/pilot/_intake/contact-sheet.html`.
   Check each photo shows the pin its id says, and fix anything listed under
   "Needs attention", then run step 4 again. Re-running is safe: originals are
   never changed and `_intake/` is rewritten.

## What it writes (`<folder>/_intake/`)

- `photos/<name>.jpg`: each photo made upright, with **all metadata removed**
  (location, device and time). The originals are left as they are.
- `manifest.json`: one case per photo, containing:
  - the pin id (`truthId`, or `unknown: true`), alternates and label confidence;
  - segments (yours plus automatic ones), conditions, notes, and a dev/test split
    (decided by the pin, about 30% dev);
  - SHA-256 of the original and the clean copy, and a perceptual hash;
  - catalogue details, if it had a catalogue;
  - leakage, and whether the photo is excluded and why.
- `contact-sheet.html`: each photo next to its pin id and title. When the
  intake has the pin's catalogue picture, that picture is shown beside it.

## Checks

| Check | What happens |
|---|---|
| Name doesn't say which pin (e.g. `IMG_1234.jpg`), with no labels.csv row | Listed under "Needs attention"; not in the manifest |
| iCloud photo not downloaded yet (`.x.HEIC.icloud`) | Listed; open the folder in Finder and wait |
| Same photo twice (identical bytes) | First by name kept, the other listed as a duplicate |
| Two photos almost identical | Warning on both (two photos of a pin should differ in condition) |
| Id not in the catalogue (with a catalogue) | Case **excluded** |
| Photo near-identical to the pin's own catalogue picture (hash distance ≤ 6, `--leak-distance`) | Case **excluded** (leakage) |
| labels.csv mistakes (bad id, unknown tag, row for a missing photo) | Listed |

The leakage check runs only when the pin's catalogue picture is available
locally: pass `--catalogue-images <dir>` with files named `<PHUK-id>.jpg`,
`.png` or `.webp`. It never downloads pictures.

## labels.csv (optional)

The first row holds the column names. Only `filename` is required. A row
overrides what the file name says.

```csv
filename,pinhunt_id,segments,conditions,notes,label_confidence,alternates
IMG_1234.jpg,PHUK-00012345,rare,in_hand;low_light,glitter finish,certain,
PHUK-00000777.jpg,UNKNOWN,,backing_card,new 2026 release,,
PHUK-00000042.jpg,,similar_variants,board,,probable,PHUK-00000043
```

- **segments**, separated by `;`: `common`, `rare`, `limited_edition`,
  `loungefly`, `paris`, `international`, `backing_card`, `similar_variants`,
  `missing_image`. With a catalogue, these are added automatically:
  - `loungefly`, `paris`, `international`, `limited_edition`, `missing_image`
    (no public photo and no Pin & Pop reference), and `similar_variants` (5 or
    more pins in the set), from the pin's details;
  - `backing_card`, from the condition;
  - `common`, unless the pin is `rare` or `limited_edition`.

  `rare` is never automatic: tag it yourself.
- **conditions**: `flat`, `in_hand`, `backing_card`, `board`, `low_light`,
  `steep_angle`, `board_crop` (19b section 2.2).
- **label_confidence**: `certain` (the default) or `probable`. Headline
  results use certain labels only.
- **alternates**: true duplicate catalogue entries that also count as correct.

## Catalogue sources

| Option | Network | Use |
|---|---|---|
| none (default) | none | Names and photos only |
| `--catalogue-export <file.json\|.csv>` | none | A local export with `pinhunt_id, title, collection, brand, manufacturer, origin, edition_type, limited_edition_size, release_year, image_url, has_reference_image, collection_size` |
| `--catalogue staging\|production` | Supabase, read-only | Live lookup |

### Catalogue lookups (`--catalogue`)

Read-only, and refused unless every check passes before connecting
(`lib/catalogue-target.mjs`):

1. `PINHUNT_ENV` equals the env named on the command line.
2. `STAGING_PROJECT_REF` and `PRODUCTION_PROJECT_REF` are both set and
   different.
3. `SUPABASE_URL` is that env's project.
4. For staging only: the target isn't a production project. This is the same
   check as the staging guard.

After connecting, the database's own `pinhunt_environment()` marker must name
the same env.

The client allows `select` queries and that marker RPC only. Insert, upsert,
update and delete throw before any request is sent. It reads:

- `pins` (id, title, set, brand, maker, origin, edition, year, image);
- `pin_images` (whether a Pin & Pop reference exists);
- a count of pins per set.

It needs `SUPABASE_SERVICE_ROLE_KEY`, because Pin & Pop references aren't
visible to the public key. The key is never printed.

Agents don't run this against production without the maintainer's OK.
Keep photos and `_intake/` out of the repo.

## Failure classes (for the bench runner)

`lib/failure-taxonomy.mjs` `classifyCase()` takes one case's truth, its
catalogue facts and the scan's diagnostics. It returns `correctTop1`,
`correctTop3` and, on a top-1 miss, one of five failure classes. If more
than one applies, the first in this list wins:

1. `missing_catalogue_record`
2. `incorrect_catalogue_metadata`
3. `candidate_retrieval`
4. `missing_catalogue_image`
5. `ai_ranking_or_verification`, with a detail: `verify_demoted`,
   `verify_missed`, `rank_missed` or `rank_only`

The source file's header has the exact rules.
