# Collection walk-through (6 Dec 2026)

What was tested, what was fixed, and what needs a decision. It follows the same approach as the [pin page walk-through](2026-12-pin-page-walkthrough.md).

## How it was tested

- The Expo web build in demo mode (no Supabase, mock data), driven with a headless browser using real taps.
- Demo collection:
  - Owned: 4 pins, one ×2.
  - For Trade: 2 pins.
  - ISO: 2 pins.
  - Board: one, "Favourites", holding 3 pins.
- Extra setups:
  - nothing collected and no boards
  - a board with an 80-character name
  - a second board for name clashes
- Sizes: 390×844 and 320×568, light and dark.
- Tabs: Boards, Sets, For Trade, ISO, and the All pins view.
- Interactions exercised:
  - grid and list views, sort, search, Share
  - opening a set, a pin or a board, then Back
  - New board, and on a board: Rename, Add Pins, Remove from board, Delete
  - select mode on every tab: Select all, each bulk action, Undo, and the confirmations
  - a board opened from a link, with no history
- Checked on every state:
  - console errors
  - horizontal overflow
  - unlabelled or small tap targets
  - whether counts match Home

**Clean:**
- No runtime errors and no overflow at 320 wide.
- Every control has a spoken name.
- Back from a set, a pin or a board returns to the same tab.
- Each tab has its own empty state.
- Share copies the list.
- Counts match Home.

## Fixed

| What | Before | After |
|---|---|---|
| Searching the Boards tab | Only board names were searched. A pin you own that is in no board (e.g. "castle", for Castle Fireworks Night) gave "No boards found", even though it is in your collection. | Matching pins show as a "Matching pins" card first, which opens All pins already filtered. The search uses the same matcher as the pin lists (title, set, brand, series and more), so the card and the list agree. "Nothing found" only when neither boards nor pins match. |
| New board with a name you already use | "Favourites" (or "  favourites") created a second "Favourites" board. | "You already have a board called “Favourites”." shows as you type, and Create is disabled. Case and spaces are ignored. |
| Renaming a board | Same as above: two boards could end up with the same name. | Same check. Changing only your own board's case is allowed. |
| Board names over 80 characters | The field accepted any length, but the database rejects more than 80 (migration 043), so the board failed to sync. | The field stops at 80. |
| Deleting a board opened from a link | Delete removed the board, then Back did nothing (no history), leaving you on "Board not found". The same "Go Back" on that screen did nothing. | Both go to Collection when there is no screen to go back to. |
| Bulk bar on the For Trade tab | "For Trade" was offered for pins that are already For Trade. Tapping it said "Marked 3 pins as For Trade", with an Undo that undid nothing. | Hidden on that tab. |
| Bulk bar on the ISO tab | "ISO" was offered for pins already on your ISO. "Board" always added nothing, because boards hold pins you have ("Added 0 pins to Favourites · 2 ISO skipped"). | Both are hidden. The bar shows Owned, For Trade and Remove. |
| Bulk status that changes nothing | Every selected pin was rewritten and counted, including ones already in that status. This was also the case on the iPad side panel, which shares the same code. | Only pins that change are written and counted ("Marked 1 pin as For Trade" when one of two was already). If none would change: "Both pins are already For Trade", and selection stays so you can pick another action. |

Tests:
- `utils/__tests__/collectionBoards.test.ts`: search finds pins in no board; uses the screen's matcher.
- `__tests__/boardSheets.test.tsx`: duplicate rename blocked; the 80-character limit; delete with no history.
- `__tests__/bulkSelectBar.test.tsx`: actions hidden per tab; only changed pins are written; "already" toast.
- `__tests__/collectionSelectMode.test.tsx`: Select all now uses For Trade, because pressing Owned on owned pins rightly does nothing now.

## Needs a decision

Each item ends with a suggestion. None of them is done here.

1. **Board menu capitalisation.**
   - The options sheet says "Rename Board" and "Delete Board", and the dialog title says "Delete Board?".
   - The sheets they open say "Rename board" and "New board".
   - The glossary's own actions are sentence case ("Add to ISO", "Submit a new pin", "Search by name"). It capitalises only the state labels Owned, ISO and For Trade.
   - **Suggestion:** sentence case: "Rename board", "Delete board", "Delete board?". This is a three-string change plus the tests that match on them.
2. **Sets tab tile for a set where you own 2 pins.**
   - Checked against the screenshots:
     - 1 owned pin: one large image, which looks fine.
     - 3–4 owned pins: a 2×2 mosaic.
     - 2 owned pins ("Classics 2024"): two small images across the top and an empty lower half. It looks unfinished rather than intentional.
   - **Suggestion:** for 2 pins, show them side by side at full tile height. This changes only the 2-pin case.
3. **Duplicate board names already saved.**
   - The app now stops new duplicates; boards already named the same are left alone.
   - The database does not enforce unique names.
   - **Suggestion:** no migration for now. A unique index would need existing duplicates renamed first. It could also make a board created offline on two devices fail to sync, instead of just showing twice.
   - First count how many there are, with a read-only query in the Supabase SQL editor:
     ```sql
     select count(*) from (
       select user_id, lower(btrim(name)) from user_boards
       group by 1, 2 having count(*) > 1
     ) d;
     ```
     If the count is 0 or a handful, the app check is enough.
4. **"Owned" on the ISO tab's bulk bar.**
   - With ISO and Board gone, the bar is Owned · For Trade · Remove.
   - "Owned" there is the "I got it" action.
   - **Suggestion:** keep "Owned". The glossary (approved in #108) makes **Owned** the label for this state everywhere. The toast already confirms the change ("Marked 1 pin as Owned"), so it isn't ambiguous.

## Not covered

- Native iOS/Android behaviour: keyboard over the New board sheet, haptics, Liquid Glass tabs, swipe back. Check on a device.
- Real Supabase data:
  - board sync across devices
  - a 500-pin collection's search speed
- iPad layout (`CollectionDeskPanel`): it shares the bulk-action logic above, but its layout was not walked through.
