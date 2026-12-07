---
name: Bulk image matcher
description: Admin batch photo → catalogue match → Pixian → publish pipeline (migration 076, staging-only, flag-gated)
---
- Routes `artifacts/api-server/src/routes/bulk-images.ts` (App Creator only, 404 unless `BULK_IMAGE_MATCHER_ENABLED=true`); services in `services/bulkImages/` (match, pipeline, publish); screens `app/admin/bulk-images/`. Runbook: `docs/admin/BULK-IMAGE-MATCHER.md`.
- Migration is **076** because 075 is taken by the board-scanning branch. `services/pinRank.ts` is a byte-identical copy of that branch's file so both can merge cleanly — keep them identical; `scan.ts` was deliberately not refactored here.
- The DB is the job queue: claim = conditional `update … eq('status', from)`; stale `matching`/`cleaning` (>10 min) are released when a batch is reopened. Retry resets only `failed_stage`.
- Pixian runs only after confirmation; the cleaned file is kept so re-matching never calls Pixian again. Failed/timed-out Pixian calls still count against `BULK_PIXIAN_MAX_PER_ITEM`.
- "Confident" requires a reference-image comparison; with no Pin & Pop/PinHunt reference image a match tops out at "possible".
- Pin & Pop images: used for matching + shown to the App Creator only; never stored in bulk tables/bucket, never published. Published rows: `pin_images.source='pinhunt_bulk_upload'`, `source_record_id`=item id → batch permission record.
- Since Nov 2026 (after #749) matching is the board scanner's: `matchPhoto` describes, then calls `boardScan/match.ts` `matchCrop` with `SINGLE_PHOTO_CONTEXT` (board-candidate search, up to 8 reference pictures downloaded server-side, format rule, 60%/40% caps, picture-index look-alikes via `lookalikePins` when `PICTURE_INDEX_ENABLED`). Settings are the `BOARD_*` ones. `boardScan/match.ts` imports `DESCRIBE_PROMPT` from `bulkImages/match.ts` and vice versa `matchCrop` — editing either prompt changes both tools.
- Size gate (Dec 2026): `cleanItem` refuses, before Pixian, a pin under `BULK_MIN_PIN_PX` (default 480 px long side, from `description.box`; whole photo for an admin crop). Error starts "Photo too small" (app groups on it); "Use anyway" = item retry with `{ allowSmall: true }` → `description.allowSmallPhoto`. vitest config sets `BULK_MIN_PIN_PX=0` for tiny test images.
- `DESCRIBE_PROMPT` box now excludes backing cards, bags, boxes and display stands (published photos kept packaging). Shared with board scanning.
