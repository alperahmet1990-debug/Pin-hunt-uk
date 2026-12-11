---
name: Profile wall
description: Instagram-style wall of pinboard photos on profiles (migration 123) — storage location, visibility rule, limits, moderation gaps
---
- Wall photos are plain images + optional caption. **No recognition / pin matching** by design (owner's request) — don't wire them into board-scan or the catalogue.
- Files live in the **private** `wall-photos` bucket (123) at `<userId>/wall/<file>.jpg` — never a public bucket, never `getPublicUrl`. Storage read policy = owner, admin, or `public.can_view_wall_image(path)` (same rule as `get_wall_photo`), so private profiles, blocks, suspensions and removed photos hide the file too. The app shows images through `components/WallPhotoImage.tsx` → `useWallPhotoUrl()` / `signWallPhotoUrl()` in `utils/communityPhoto.ts` (batched `createSignedUrls`, 15-minute URLs, cached; cache cleared on sign-out and after a block). `wall_photos.image_path` stores the object path (a CHECK keeps it in the owner's wall folder; unique). Account deletion includes the bucket (123's `list_account_storage_objects`, API `USER_CONTENT_BUCKETS`).
- Owner reads/writes `wall_photos` directly (RLS). Everyone else reads via `get_collector_wall` / `get_wall_photo` with the same visibility rule as `get_collector_for_trade_pins` (117): public, adult, unsuspended, no block either way.
- Limits in a trigger: 500 photos per collector, 30 per 24 h; suspended and under-18-closed accounts refused (also for likes and comments).
- Moderation: owner or admin can delete a row, and the file (storage delete policy allows both; the app removes it after the row).
- 124 adds likes, comments and reports. Tables have NO client policies (reports: admin read/delete only); every action goes through SECURITY DEFINER functions built on `pinhunt_private.wall_photo_visible`, so block/privacy/suspension rules live server-side (unlike post_comments, which filter blocks client-side). Photo owner may delete any comment on their photo. Comments by blocked, suspended or under-18-closed authors are hidden (and not counted) for everyone but admins. 60 comments/24 h. Reports surface in admin Community Moderation via `components/admin/WallReportsSection.tsx`.
- SQL is covered by `scripts/catalogue-gap/profile-wall-123-124.test.mjs` (PGlite, incl. an `authenticated`-role RLS check) — the sanctioned way to exercise migrations; the agent guard blocks real DB access.
- UI: `components/ProfileWallGrid.tsx`, `hooks/useWallPhotos.ts`, `app/wall/new.tsx`, `app/wall/[id].tsx`; shown on the Profile tab ("YOUR WALL") and `/collector/[username]`.

## Walls feed, wall activity and pushes (migration 125)

- `get_walls_feed(before, limit≤30)`: newest wall photos from everyone the viewer may see (same rule as 117/124; own photos included), with like/comment counts and `liked_by_me`. Keyset paging on `created_at`.
- `get_wall_activity()` / `get_wall_activity_unread_count()` / `mark_wall_activity_seen()`: likes on my photos grouped per photo (latest liker + `other_count`), comments one by one, last 60 days, blocked/suspended actors hidden. "Seen" lives in `wall_activity_reads` (no client access).
- Pushes: triggers on `wall_photo_likes` / `wall_photo_comments` write `push_outbox` rows with kind `'wall'` (125 widens the kind check) and `data.wallPhotoId`. Likes dedupe to one push per photo per UTC hour. No push for self, blocked either way, or suspended actors. App routes `wallPhotoId` → `/wall/<id>` (`lib/pushNotifications.ts`).
- App: Community tab has a Posts | Walls `SegmentedControl` (`?view=walls` deep-links); Walls renders `components/WallsFeed.tsx`; "+" posts to the wall there. `app/wall/activity.tsx` lists activity and marks it seen; Home's needs-you line gets "N new on your wall" (`needsYouParts({ wall })`, `useWallActivityUnread`); own profile wall header has an "Activity" link.
- PGlite test: `scripts/catalogue-gap/walls-feed-125.test.mjs` (stubs `push_outbox` and `profiles.display_name`).
