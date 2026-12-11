# eBay Marketplace Account Deletion

PinHunt keeps a direct eBay integration for shopping and referral links, authorised-seller photos and admin catalogue checks. eBay requires every app with a production keyset to handle its Marketplace Account Deletion notices. This page covers how the API server handles them and how to switch on the purge.

Code: `artifacts/api-server/src/routes/ebay-deletion.ts` and `artifacts/api-server/src/services/ebayAccountDeletion/`.

## Endpoint

`/api/ebay/account-deletion` (production API). **This endpoint must stay subscribed in the eBay developer portal** (Alerts and Notifications → Marketplace Account Deletion). If eBay cannot reach it or verify it, it disables the production keyset, and every eBay call then fails with 401 `invalid_client`.

- `GET ?challenge_code=…`: the portal's verification challenge (unchanged).
- `POST`: a deletion notice.
  1. The `X-EBAY-SIGNATURE` header is checked against eBay's public key for its `kid`. The key comes from the Notification API with the app token and is cached for an hour.
     - A missing or invalid signature returns `412`, and nothing is read or changed.
     - If the key can't be fetched, the server returns `500`, so eBay sends the notice again later.
  2. The username is looked up in PinHunt's tables.
  3. The server returns `204`. A repeated notice changes nothing more.

## What PinHunt stores about eBay users

PinHunt stores eBay usernames only, never eBay user ids. They appear in these places:

| Where | What |
|---|---|
| `authorised_sellers.platform_username` (platform `ebay`) | the seller's username, plus any mention of it in that row's text fields |
| `bulk_image_batches.title / supplier_name / permission_notes` | "Authorised seller ebay:<username> (authorised_sellers <id>)" |
| `pin_submissions.notes / credit_text` (source `authorised_seller`) | "(ebay:<username>)" and the credit |
| `pin_images.attribution_text` | the seller's public credit, when that credit is the username, on that seller's own photos only (linked through `seller_photos` or the seller's `bulk_image_batches`) |
| `seller_items.title / description_text` | mentions of the username in that seller's own listings |

Market tables (`market_listings` and related) hold no seller details. The Browse adapter's per-seller key is kept in memory only.

## What the purge does

The purge only anonymises. It deletes no rows: pins, photos, listings, valuations and permission records all stay.

- The username becomes `deleted-<seller id>`. Text that mentions the username, and credits that are just the username, become "Former eBay seller".
- The seller's syncs are switched off, and an active seller is set to `suspended`.
- A dated line is added to `authorised_sellers.notes`. It does not include the username.
- Dependent rows are changed before the seller row. If a run fails part-way, the next attempt finds the seller again. Once the seller row is done, nothing matches any more.

Logs show the notification id, the topic, whether anything matched and the per-table counts. They never show the username, the user id or the payload.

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
4. Keep the portal subscription active and the endpoint URL unchanged (`EBAY_DELETION_ENDPOINT_URL` must match the portal byte for byte).
