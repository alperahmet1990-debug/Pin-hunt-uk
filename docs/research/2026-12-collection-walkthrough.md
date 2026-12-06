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
| Searching the Boards tab | Only board names were searched. A pin you own that is in no board (e.g. "dumbo") gave "No boards found", even though it is in your collection. | Matching pins show as a "Matching pins" card first, which opens All pins already filtered. The search uses the same matcher as the pin lists (title, set, brand, series and more), so the card and the list agree. "Nothing found" only when neither boards nor pins match. |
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

1. **Board menu capitalisation.**
   - The options sheet says "Rename Board" and "Delete Board", and the dialog title says "Delete Board?".
   - The sheets they open say "Rename board" and "New board", and the glossary uses sentence case.
   - Suggest sentence case throughout. Left as is because tests and screenshots reference the current text.
2. **Sets tab mosaic for small sets.**
   - A set where you have 1–2 pins shows a 2×2 mosaic with empty cells. That reads as "missing", which may be the intent (sets are first-class, so the gaps are pins to collect).
   - The alternative is one large image when fewer than 3 are owned.
3. **Duplicate board names already saved.**
   - The check stops new duplicates; boards already named the same are left alone.
   - The database does not enforce unique names. Adding that would be a migration, so it is not done here.
4. **Select mode on the ISO tab.**
   - With ISO and Board gone, the bar is Owned · For Trade · Remove.
   - "Owned" from ISO is the "I got it" action. Consider labelling it "Got it" on that tab.

## Not covered

- Native iOS/Android behaviour: keyboard over the New board sheet, haptics, Liquid Glass tabs, swipe back. Check on a device.
- Real Supabase data:
  - board sync across devices
  - a 500-pin collection's search speed
- iPad layout (`CollectionDeskPanel`): it shares the bulk-action logic above, but its layout was not walked through.
