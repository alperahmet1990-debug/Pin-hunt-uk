---
name: Profile wall
description: Instagram-style wall of pinboard photos on profiles (migration 119) — storage location, visibility rule, limits, moderation gaps
---
- Wall photos are plain images + optional caption. **No recognition / pin matching** by design (owner's request) — don't wire them into board-scan or the catalogue.
- Files live in the existing `community-photos` bucket at `<userId>/wall/<file>.jpg`, so 010's own-folder storage policies and account-deletion clean-up (051/080) already cover them. `wall_photos.image_path` stores the object path (a CHECK keeps it in the owner's wall folder); the app builds the public URL with `wallPhotoUrl()` in `utils/communityPhoto.ts`.
- Owner reads/writes `wall_photos` directly (RLS). Everyone else reads via `get_collector_wall` / `get_wall_photo` with the same visibility rule as `get_collector_for_trade_pins` (117): public, adult, unsuspended, no block either way.
- Limits in a trigger: 500 photos per collector, 30 per 24 h, suspended accounts refused.
- Moderation: owner or admin can delete a row. Admin delete leaves the file (storage policy is owner-only) until account deletion. Reporting is the existing user-level report from the photo's More menu; there is no per-photo report yet.
- UI: `components/ProfileWallGrid.tsx`, `hooks/useWallPhotos.ts`, `app/wall/new.tsx`, `app/wall/[id].tsx`; shown on the Profile tab ("YOUR WALL") and `/collector/[username]`.
