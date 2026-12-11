# Per-copy inventory (ADR)

Status: option D accepted 11 Dec 2026. Owned + ISO in V1 approved by the
maintainer 11 Dec 2026, along with the answers under "Decisions" at the end.
Source: launch plan section 7. None of the per-copy migrations are applied
yet; the prerequisite migrations 117 (#1128) and 118 (#1134) are.

## Context

- `user_pins` is one row per collector and pin, `UNIQUE (user_id, pin_id)`
  (001), with one `status` and `quantity >= 1` (036). "3 copies, 1 for trade"
  can't be stored: For Trade ×3 means all three.
- The unique key carries weight: the location foreign key (067), the
  one-row-per-pin pick in `trade_write_items` (070), the catalogue remap
  script. Boards store pinhunt ids, so they don't change.
- The app writes only through `set_user_pin_status(es)` (036, 044) and reads
  `status`/`quantity`. Keeping those keeps old builds working. RLS also allows
  direct owner writes (002), so the design must survive them.
- Public For Trade reads are being tightened in parallel (#1092): migration 117
  moves them to column-limited RPCs; a deferred step then removes the older
  direct read path (006, and realtime 013) once a minimum app version is enforced.

## Decision

Option D. For V1, split the quantities on the existing `user_pins` row.
Optional copy detail records (`user_pin_copies`: photo, condition, price)
come after launch and never change the counts. Both parts together are
option D; the other options are not used.

- `total_owned_qty`: every copy you have, For Trade copies included.
- `for_trade_qty`: how many of those you'd trade (≤ total).
- `iso`: you're looking for this pin, independent of the counts.
- `iso_note`: optional and owner-only ("upgrade").

**Why `total_owned_qty`:** the CHECK `for_trade_qty <= total_owned_qty` reads
correctly. `total_qty` could be read as including ISO or traded pins, and is
too close to the legacy `quantity`. Kept copies are total minus For Trade,
derived and never stored. Legacy `status`/`quantity` stay, derived by a
trigger, until contract.

## Final schema (sketch, not a migration)

```sql
alter table public.user_pins
  add column total_owned_qty integer not null default 0,
  add column for_trade_qty   integer not null default 0,
  add column iso             boolean not null default false,
  add column iso_note        text;

alter table public.user_pins
  add constraint user_pins_total_owned_qty_check check (total_owned_qty between 0 and 999),
  add constraint user_pins_for_trade_qty_check   check (for_trade_qty between 0 and total_owned_qty),
  add constraint user_pins_holds_something_check check (total_owned_qty > 0 or iso),
  -- V1 only, see the assessment: no ISO on a pin you're trading away.
  add constraint user_pins_iso_not_for_trade_check check (not (iso and for_trade_qty > 0)),
  add constraint user_pins_iso_note_check check (
    iso_note is null or (iso and char_length(iso_note) <= 60));

create index user_pins_for_trade_pin_idx on public.user_pins (pin_id, user_id) where for_trade_qty > 0;
create index user_pins_iso_pin_idx       on public.user_pins (pin_id, user_id) where iso;
```

Derivation trigger (BEFORE INSERT OR UPDATE). Split columns win. A write that
changes only the legacy columns (old RPC or a direct write) is mapped by
`legacy_holding`, the adapter below.

```sql
create function public.user_pins_sync_holding() returns trigger
language plpgsql set search_path = public as $$
declare split_changed boolean; legacy_changed boolean;
begin
  if tg_op = 'INSERT' then
    split_changed  := new.total_owned_qty > 0 or new.iso;
    legacy_changed := not split_changed;
  else
    split_changed  := (new.total_owned_qty, new.for_trade_qty, new.iso)
                      is distinct from (old.total_owned_qty, old.for_trade_qty, old.iso);
    legacy_changed := (new.status, new.quantity) is distinct from (old.status, old.quantity);
  end if;
  if legacy_changed and not split_changed then
    select h.total_owned_qty, h.for_trade_qty, h.iso
      into new.total_owned_qty, new.for_trade_qty, new.iso
      from public.legacy_holding(old, new.status, new.quantity) h;  -- old is null on insert
  end if;
  new.status   := case when new.for_trade_qty > 0 then 'for_trade'
                       when new.total_owned_qty > 0 then 'owned'
                       else 'wanted' end;
  new.quantity := greatest(new.total_owned_qty, 1);
  if not new.iso then new.iso_note := null; end if;
  return new;
end $$;

create trigger user_pins_sync_holding before insert or update on public.user_pins
  for each row execute function public.user_pins_sync_holding();
```

Old builds see an Owned + ISO row as `owned`, and a split row as For Trade
×total.

**067 trigger rewrite.** `clear_location_when_wanted` fires on `update of
status`, which a new-RPC update never names. Replace it with an AFTER UPDATE
trigger (no column list) that clears the location when `total_owned_qty`
goes from above 0 to 0. An Owned + ISO pin keeps its location.

## Backfill

It runs in the expand migration, before the trigger is created, with
`user_pins_updated_at` disabled inside the transaction.

**Order matters.** The new columns default to 0 and false, so
`user_pins_holds_something_check` would fail on every existing row if it
were added first. In the migration: add the columns, run this backfill, then
add the CHECKs. Alternatively add them `NOT VALID` and run `VALIDATE
CONSTRAINT` after the backfill. The schema block above lists them together
for reading only.

```sql
update public.user_pins set
  total_owned_qty = case when status in ('owned','for_trade') then quantity else 0 end,
  for_trade_qty   = case when status = 'for_trade' then quantity else 0 end,
  iso             = (status = 'wanted');
```

For Trade ×N becomes `for_trade_qty = N`. Preflight: rows with
`status = 'traded'` must be 0, or stop. The update writes every row and emits
realtime events, so run it off-peak and watch Disk IO. Parity: derived
status and quantity equal the old values on every row.

## RPCs

New, SECURITY DEFINER, taking the absolute desired state:

```sql
set_user_pin_holding(p_pinhunt_id text, p_total_owned_qty integer,
  p_for_trade_qty integer, p_iso boolean, p_iso_note text default null) returns void
set_user_pin_holdings(p_items jsonb) returns jsonb  -- ≤500 items, returns failed items like 044
```

They keep the 028 archived-pin guard. All zero and no ISO deletes the row
(`trade_items` is `on delete set null`, 070).

Legacy `set_user_pin_status(text, text, integer)` keeps its signature and its
upsert. The trigger does the adapting. `E` is the existing row
(t = total, f = for trade, i = iso).

| Old call | Existing row | Result |
|---|---|---|
| `none` | any | Delete the row (drops ISO too) |
| `wanted` | any | t=0, f=0, i=true (old builds confirm "no longer own" first). `iso_note` is kept; the trigger clears it only when `iso` becomes false |
| `owned`, q | none | t=q, f=0, i=false |
| `owned`, q | t>0 | t=q, f=0, i kept |
| `owned`, q | ISO only | t=q, f=0, i=false (got it) |
| `for_trade`, q | none, ISO only or f=0 | t=q, f=q, i=false (all copies, as today) |
| `for_trade`, q | f=t (all for trade) | t=q, f=q |
| `for_trade`, q | 0<f<t (split) | t=q, f=min(f,q). A −1 from an old build removes a kept copy first |
| same status and q as derived | any | No change |
| `traded` or unknown | any | Raises an error, as today |

`set_user_pin_statuses` (044) loops over it, so it inherits this.

## Readers to switch

| Where | Change |
|---|---|
| `get_potential_trades` (007) | Wanted means `iso`. For Trade means `for_trade_qty > 0`. Add a `for_trade_qty` output (drop and recreate: the return type changes) |
| `get_collectors_nearby` (020) | `viewer_wanted` and `wanted_count` use `iso`. For Trade CTEs and `for_trade_count` use `for_trade_qty > 0`. Counts stay unique pins |
| Chat pin validation (032) | "Owned" means `total_owned_qty > 0`. The For Trade badge means `for_trade_qty > 0` |
| Community prices (065, two places) | `total_owned_qty > 0` |
| `trade_write_items` (070) | `total_owned_qty > 0`. Order by `for_trade_qty > 0` |
| `get_shared_list` (103/104) | ISO list uses `iso`. Trade list uses `for_trade_qty > 0`. Optional `for_trade_qty` output |
| 117 public RPCs | Built on the split columns from the start |
| Direct read path (006) and realtime (013) | 117 adds RPCs; the deferred step removes the direct path. Hard dependency, see Rollout |
| `scripts/catalogue-gap` remap | Merge duplicates: t and f = greatest; i = either, unless f > 0 |

Unchanged: catalogue visibility (027, 076, 084), account deletion (051,
059), API server `pin_id` reads.

## App changes

- **Model:** `CollectionEntry { pinId, owned, forTrade, iso, isoNote?, notes,
  dateAdded }`. New `utils/holding.ts`: `isHeld`, `keptCopies`,
  `legacyStatusOf`, and `fromLegacy(entry, status, quantity)`, a TS mirror of
  the adapter table that shares its test table.
- **Persisted state:** `@pinhunt_collection_v1` entries are normalised on load
  through `fromLegacy`. Pending values in `@pinhunt_collection_pending_v1` can
  be a bare string (oldest builds), `{status, quantity}` or the new shape. All
  are normalised against the cached entry before `hydrate()`, after the owner
  check (`collection-mutation-ordering`).
- **Pull:** select the four new columns. Fall back to `fromLegacy` if absent.
- **Push queue:** the change becomes the holding, and `changesMatch` compares
  all fields. It calls the new RPCs. On PGRST202 (function missing) it sends
  once through the legacy RPC, as a safety net only.
- **Context:** `setOwned`, `setForTrade`, `setIso(on, note?)`, `setHoldings`
  (bulk). `setStatus(es)` stay as wrappers. `restoreEntry(ies)` take full
  holdings so Undo stays exact.

- **UI** (`QuickAddSheet`, `PinActionsSheet`, `BulkSelectBar`, tiles,
  badges, `collectionStatusLine`): the status radio group becomes a
  **Copies** stepper, a **For Trade** stepper (0..copies, moves copies between
  kept and For Trade) and an **ISO** toggle. The status line reads "You own 3
  · 1 for trade". Bulk For Trade on held pins asks "All copies / One each".
  Bulk ISO on held pins keeps the copies.
- **Also switch:** `partitionByStatus`, the `BoardsContext` held filter,
  `useFindTrades`, `find-trades`, `traders/[pinId]`, Home counts,
  `exportCollection`, `boardScan`, `setTraders`, demo mock data.

## Trade completion

In `tradeCollectionUpdate`:

- **Sent:** For Trade copies leave first, then kept copies ("Keep 2, 0 for
  trade").
- **Received, not held:** "Mark Owned".
- **Received, ISO only:** "Mark Owned and take off your ISO", as today.
- **Received, Owned + ISO:** two ticked rows, "Add to your copies (3 in all)"
  and "Take off your ISO". Untick the second to keep hunting an upgrade.

A trade update never adds For Trade copies.

## Manual removal (≤2 taps)

- Copies −, with only one kind of copy: one tap.
- Copies −, with both kinds: an inline choice appears, "A kept copy" or "A
  For Trade copy". Two taps, no modal.
- Last copy: today's confirmation. With ISO on, the pin stays on your ISO.
- For Trade −: moves a copy back to kept. Nothing leaves the collection.

## Counts

- Home and Collection: **Pins** (unique, `owned > 0`) is the headline.
  **Copies** (the sum) is second: "312 pins · 340 copies".
- For Trade: unique pins with `forTrade > 0`, copies second.
- ISO: pins with `iso`, Owned + ISO included.
- Set progress counts each owned pin once. ISO never counts.

## Public outputs

Public outputs show only For Trade pins and `for_trade_qty`. They never show
`total_owned_qty`, kept copies, notes, `iso_note`, prices, condition or
location. The ISO page lists pins only. Nearby and matching counts are unique
pins.

While the older direct read path (006) exists, a split row would make owned
totals visible beyond the RPCs, so **no split row (f < t) may exist until the
deferred step from #1092 has removed it.** After the backfill every row has
f = 0 or f = t, so expand is safe before that. The app release that writes
splits must wait for it (and therefore for the minimum version, #1099).

## Minimum app version

`app.json` `version` stays 1.0.0 and fixes ship over the air
(`runtimeVersion: fingerprint`), so the version string can't be used.

1. **Client level:** a JS constant `CLIENT_API_LEVEL`, an integer bumped when
   a release needs a newer server contract. Per-copy is level 2. No constant
   means level 1.
2. **Header:** `global.headers: { 'x-pinhunt-api-level': '2' }` in
   `createClient` (`lib/supabase.ts`), and on API server calls. SQL reads
   `current_setting('request.headers', true)::json->>'x-pinhunt-api-level'`.
3. **Server config:** table `client_requirements (platform text primary key,
   min_api_level int, message text, store_url text)`, read by anon through
   `get_client_requirements()`. Changing it is a production write.
4. **App gate:** `ClientRequirementsGate` in `app/_layout.tsx`, outside
   `AuthGuard` so it works signed out. It checks at launch and on
   foreground. Below the minimum it shows a full-screen "Update required",
   tries `Updates.fetchUpdateAsync()` first, then offers the store link. A
   network error never gates.
5. **Enforcement:** the legacy RPCs count calls by day and level
   (`legacy_rpc_calls`). At contract they raise `PH_UPDATE_REQUIRED` below the
   minimum before they're dropped.

The gate ships in the per-copy release or earlier. Older builds only see
sync errors, and keep changes in their pending queue.

## Rollout

| Step | What | Production approval |
|---|---|---|
| 0 | 117 applied (public reads on RPCs), then the deferred step removing the direct read path, after #1099 | Yes (WS4) |
| 1 Expand + backfill | Columns, backfill, CHECKs, indexes, sync trigger, 067 rewrite, new RPCs, `client_requirements`, `legacy_rpc_calls` (proposed 118) | Yes. Staging first, then the verify SQL |
| 2 Switch readers | 007/020/032/065/070/104 rewrites (proposed 119). Parity checks before and after | Yes |
| 3 Dual write | App level 2: reads the new columns, writes the new RPCs, has the gate. Old builds use the adapter | App release (maintainer). Needs step 0 |
| 4 Contract | At least 60 days and the legacy call count near 0 for 14 days: set `min_api_level = 2`, legacy RPCs raise, then drop them | Yes, each one |
| 5 Later | Drop the derived trigger, then `status` and `quantity` | Yes. Destructive, separate approval |

Rollback for 1–2: drop the sync trigger and restore the 067 trigger. Legacy
columns stay correct throughout.

## Test plan

- **SQL** (`supabase/verify/118_verify.sql`, staging): backfill parity; each
  CHECK; every adapter row, including split and Owned + ISO rows; direct
  writes; the 067 trigger (kept while owned, cleared at 0); the archived-pin
  guard; bulk failures; matching, nearby and shared-list parity before and
  after; no owned totals or notes in public RPCs; RLS as a second user;
  `PH_UPDATE_REQUIRED` by header.
- **App** (jest): `fromLegacy` on the same table; old cache and both old
  pending shapes; delayed hydration; out-of-order responses; repeated taps on
  both steppers; a stale pull during a pending write; trade update for 1 of 3
  and Owned + ISO; the removal choice; set progress counted once; counts;
  export; share; the gate.
- **Compatibility:** the old pull query on the new schema; an old build on
  split and Owned + ISO rows (staging); the demo-mode screenshot run.

## Assessment: Owned + ISO on the same pin

**1. Legacy status.** Derived `owned`: old builds show Owned and can't see
the ISO. Adjusting copies keeps it. Choosing ISO confirms "no longer own", as
today. Removing drops it. Acceptable for a short overlap.

**2. Matching and other places that assume wanted means not owned.**

| Place | Today | Change |
|---|---|---|
| `get_potential_trades`, `get_collectors_nearby` | `status = 'wanted'` | `iso`. An owned pin then matches others' For Trade copies |
| Self-matching | Different users only; `getForTradeInventory` excludes the viewer | None |
| X-for-X between two upgrade hunters | — | Blocked by the ISO-not-For-Trade CHECK in V1 |
| `useFindTrades` `wantedIds`, `find-trades` ISO count, Home ISO count | status | `iso` |
| `partitionByStatus` (else-if chain) | exclusive | A pin can be in both Owned and ISO |
| Set progress, "add missing to ISO" (`pinsToAddToIso`) | missing = not held | None. Owned pins aren't missing |
| 067 trigger | clears on ISO | Clears when copies reach 0 (needed anyway) |
| Chat validation (032) | owned or For Trade | `total_owned_qty > 0`. No ISO rule |
| Shared ISO page (104) | `wanted` | `iso`. Shows the pin, not that it's owned |
| `traders/[pinId]` "on your ISO" | status | `iso` |
| `exportCollection` | one section per pin | The pin is listed under Owned and ISO |
| `boardScan` "already held" | wanted on held = skip | Unchanged in V1 |
| `dropsCopies` and "move to ISO" confirmations | owned to ISO drops copies | Gone: ISO is a toggle |

**3. UI.** An ISO toggle beside the Copies stepper. With copies > 0 and ISO
on, an optional note line appears ("upgrade"). Tiles show the owned tick and a
small ISO bookmark: "You own 1 · on your ISO". While any copy is For Trade the
toggle is off, with "Take copies off For Trade to add to ISO".

**4. Trade completion.** Two pre-ticked rows (see Trade completion). One tap
keeps the ISO.

**5. Effort compared with ISO-exclusive.**

| Layer | ISO-exclusive | Owned + ISO | Delta |
|---|---|---|---|
| Schema, trigger, backfill | M | M | 0 (one CHECK swapped, `iso_note` added) |
| Legacy adapter | S | S | +XS (keep `iso` on owned writes) |
| SQL readers | M | M | 0 (they move to `iso` either way) |
| App model, sync, normalisation | M | M | 0 |
| Sheets, bulk, badges | M | M | +S (toggle and note; the confirmation paths are removed) |
| Lists, counts, export, find trades | S | S | +S (about 8 call sites stop assuming one state) |
| Trade update | S | S | +XS (one extra row) |
| Tests | M | M | +S (about 15 cases) |

The delta is about 2–3 dev days on a 2–3 week workstream. The risk is low:
old builds fall back to "Owned", a CHECK blocks X-for-X, and public outputs
don't change. Adding it later costs more: a second adapter change, a second
persisted-state migration, and unlearning "moving to ISO drops copies".

**Recommendation: support Owned + ISO in V1.** Keep ISO + For Trade on the
same pin blocked by CHECK. Relaxing it later needs no data change.

## Decisions (maintainer, 11 Dec 2026)

These were approved as recommended (#1149) and replace the former open questions.

1. **Owned + ISO on the same pin: in V1**, as in the assessment above. ISO
   + For Trade on the same pin stays blocked by CHECK.
2. **ISO + For Trade on one pin** (trade the worn copy, hunt a mint one): not
   in V1. Revisit after launch; matching would first need to skip X-for-X.
3. **`iso_note` stays private.** It never appears on the shared ISO page.
4. **Keep the 10-per-pin cap** on `trade_items.quantity` (070).
5. **A −1 from an old build on a split row removes a kept copy**, so the
   For Trade listing others can see is unchanged.
6. 117 keeps the direct read path for old builds; a deferred step removes it
   after the minimum version (#1099, #1136). Split-writing waits for it.
   The maintainer applied 117 and 118 on staging and production on 11 Dec
   (recorded in #1128 and #1134).
