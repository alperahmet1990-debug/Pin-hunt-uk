# eBay Marketplace Account Deletion

PinHunt keeps a direct eBay integration for shopping and referral links, authorised-seller photos and admin catalogue checks. eBay requires every app with a production keyset to handle its Marketplace Account Deletion notices. This page covers how the API server handles them and how to switch on the purge.

Code: `artifacts/api-server/src/routes/ebay-deletion.ts` and `artifacts/api-server/src/services/ebayAccountDeletion/`.

## Endpoint

`/api/ebay/account-deletion` (production API). **This endpoint must stay subscribed in the eBay developer portal** (Alerts and Notifications → Marketplace Account Deletion). If eBay cannot reach it or verify it, it disables the production keyset, and every eBay call then fails with 401 `invalid_client`.

- `GET ?challenge_code=…`: the portal's verification challenge (unchanged).
- `POST`: a deletion notice.
  1. The `X-EBAY-SIGNATURE` header is checked against eBay's public key for its `kid`. The key comes from the Notification API with the app token and is cached for an hour (served stale while it refreshes).
     - Lookups to eBay are capped per minute: kids seen before have their own budget; never-seen kids share a global cap and a smaller per-IP cap.
     - `EBAY_NOTIFICATION_KNOWN_KIDS` (optional, comma-separated) lists kids already seen from eBay, so after a restart they are fetched from the known-kid budget straight away. Add the kid from a verified notice's log line (`kid`).
     - A missing or invalid signature returns `412`, and nothing is read or changed.
     - If the key can't be fetched, the server returns `500`, so eBay sends the notice again later.
  2. The username is looked up in PinHunt's tables.
  3. The server returns `204`. A repeated notice changes nothing more.

## What PinHunt stores about eBay users

PinHunt stores eBay usernames only, never eBay user ids. They appear in these places:

| Where | Rows tied to the seller by |
|---|---|
| `authorised_sellers` (platform `ebay`) | the row itself: `platform_username`, and its text fields |
| `seller_items.title / description_text` | `seller_id` |
| `bulk_image_batches.title / supplier_name / permission_notes` | the seller's `seller_photos.bulk_batch_id`, or "(authorised_sellers <id>)" in the notes |
| `pin_submissions.notes / credit_text` (source `authorised_seller`) | `seller_item_id` / `seller_photo_id` pointing at the seller's listings or photos |
| `pin_images.attribution_text` | `source_record_id` = the seller's `seller_photos` id, or a bulk item from those photos or batches |

Market tables (`market_listings` and related) hold no seller details. The Browse adapter's per-seller key is kept in memory only.

## What the purge does

The purge only anonymises. It deletes no rows: pins, photos, listings, valuations and permission records all stay.

- Only the rows tied to the seller (table above) are read; no table is searched for the username text.
- On those rows, only structured values change to "Former eBay seller": the token `ebay:<username>`, fields whose whole value is the username, the script-written prefixes "<username> · " (batch titles) and "From authorised seller <username> (" (draft notes), and credits equal to the seller's old credit. A username boundary is any character that can't be in an eBay username (letters, digits, `.`, `_`, `-` and `*` can), so `pin` never matches inside `pin-uk`.
- Other free-text mentions are **not** rewritten, so ordinary words (a seller called `pins`, a title "Disney pins") are never changed. They are counted as `residualMentions` in the log; when that is above 0, review the seller's rows by hand.
- The username becomes `deleted-<seller id>`.
- The seller's syncs are switched off, and an active seller is set to `suspended`.
- A dated line is added to `authorised_sellers.notes`. It does not include the username.
- Dependent rows are changed before the seller row. If a run fails part-way, the next attempt finds the seller again. Once the seller row is done, nothing matches any more.

Logs show the notification id, the topic, the kid, whether anything matched, the per-table counts and the matched PinHunt seller ids (`sellerIds`, internal `authorised_sellers.id` values). They never show the username, the user id or the payload. Before the signature is verified, only the reason and the kid are logged.

## Flag

`EBAY_ACCOUNT_DELETION_PURGE_ENABLED` (API server) is off by default.

- **Off (dry run):** the signature is still checked and matches are counted, but nothing changes. Log line: "dry run (purge disabled), counts only".
- **`true`:** matching data is anonymised as described above.

No migration is needed. The server keeps idempotency in memory per process, and the anonymised data itself means a repeat finds nothing to change.

## Rollout

1. **Staging:** deploy with the flag off.
   - Confirm that a portal "Send test notification" (or a real notice) produces a `204` and a dry-run log line. A request with no signature should get `412`.
   - Use a test seller row with a made-up username to check the counts.
2. **Staging, flag on:** set `EBAY_ACCOUNT_DELETION_PURGE_ENABLED=true`.
   - Replay a signed notice for the test seller. Check that only that seller's rows changed and that a second replay changes nothing.
   - Watch for `500` responses. A `500` means a key or database failure, and eBay will retry.
3. **Production:** deploy with the flag off and watch the dry-run logs for a few days. Any `matched: true` line means an authorised seller closed their eBay account. Then set the flag to `true`.
4. **Replay dry-run matches.** eBay does not resend a notice that got `204`, so matches seen while the flag was off must be processed by hand once it is on:
   - Collect `sellerIds` from every "dry run (purge disabled)" line with `matched: true`.
   - For each id, run `processEbaySellerDeletionById(db, sellerId, { dryRun: true })` from `services/ebayAccountDeletion/purge.ts` with the service-role client (staging first), check the counts, then run it again with `dryRun: false`. It reads the username from the seller row (a dry run leaves it unchanged) and skips a seller that is already anonymised.
5. Keep the portal subscription active and the endpoint URL unchanged (`EBAY_DELETION_ENDPOINT_URL` must match the portal byte for byte).
