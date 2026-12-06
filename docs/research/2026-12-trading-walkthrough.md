# Trading walk-through (6 Dec 2026)

What was tested, what was fixed, and what needs a decision. Same approach as the [Collection walk-through](2026-12-collection-walkthrough.md).

## How it was tested

- The Expo web build, driven with a headless browser using real taps.
- Trading needs a signed-in user and other collectors, which demo mode doesn't have. So the build pointed at a fake Supabase that answered every request locally from fixtures. Nothing touched a real project.
- Fixture data:
  - You and three collectors:
    - one in Reading
    - one in Leeds who isn't taking new messages
    - one in the EU
  - Eight pins, with collections, ISO and For Trade spread across all four users.
  - One trade in each state:
    - incoming proposal
    - outgoing proposal
    - in progress, where you have posted
    - in progress, where they have posted and you haven't
    - problem reported
    - completed
    - cancelled
  - A trade id that doesn't exist.
- Screens:
  - Trades (My trades)
  - every trade state
  - Who has this pin for trade
  - Find trades
  - Set traders
  - a collector's match page
  - Price trade pins
  - Trading safely
- Sizes: 390×844 and 320×568, light and dark. That's 56 screen states.
- Interactions exercised:
  - Accept, which sends the items version
  - Decline, with its confirmation
  - Cancel, with its confirmation
  - Change the pins
  - Mark posted, with carrier and tracking
  - Received, with its confirmation
  - Report a problem
  - Rate the trade
  - "Update your collection?" after a completed trade: Not Now, then reopen
  - sending a chat message
  - Message from Set traders
  - View match from Find trades and from the traders list
- Checked on every state:
  - console errors
  - horizontal overflow
  - unlabelled or small tap targets

**Clean:**
- No runtime errors, and no overflow at 320 wide.
- Every control has a spoken name.
- Each write goes to the right call with the right data.
- Decline and Cancel both ask first.
- "Update your collection?" is offered once and doesn't come back after Not Now and a reload.
- The Potential match banner buttons are small, but their tap area is padded (hitSlop 14).

## Fixed

| What | Before | After |
|---|---|---|
| A trade that doesn't exist (an old link, or one that was deleted) | "Trade not found." with no way out except the browser's back button, under the title "Trade with the other collector". | A "Go to Trades" button, and the title is just "Trade". |
| Your own tracking | After you marked your pins posted, the carrier and tracking number you entered weren't shown anywhere, and the fields came back empty. | "Your tracking: Royal Mail · AB123456789GB" under the other collector's tracking. |
| A proposal at 320×568 | The screen jumped to the bottom of the chat on open. Accept and Decline were visible, but "Pins in this trade" (what you'd be agreeing to) was scrolled out of view. | Proposals open at the top. Trades already agreed still open at the latest message. |
| Dates on Trades | "06/12/2026", while the trade's own timeline says "4 Dec 2026". A proposal was dated by its last change, not when it was made. | "4 Dec 2026", in the same format as the timeline. A proposal shows the day it was made. Others show the day of their last change. |
| "Not taking new messages" on a collector's match card | The note sat on the card's bottom border. | Spaced inside the card and centred. |
| Find trades, a collector with no display name | "alice.pins" | "@alice.pins", as everywhere else. |
| Find trades, "Based on your collection" with nothing to suggest | "Add a few pins you own or are looking for…", even when you already own pins. | Owners see "Nothing new to suggest yet. Pins for trade that suit your collection will show here." Someone with no pins still gets the original prompt. |

Tests:
- `__tests__/tradingWalkthrough.test.tsx`:
  - Trades dates.
  - "Trade not found" → Go to Trades.
  - Your tracking.
- `utils/__tests__/tradeActions.test.ts`: `ownSideTracking`, from either side of the trade.
- `__tests__/findTradesViewMatch.test.tsx`:
  - @username when there is no display name.
  - The "Based on your collection" text, with and without pins.

Each new test fails on the old code.

## Needs a decision

Each item ends with a suggestion. None of them is done here.

1. **No back button on stack screens opened from a link or after a refresh.**
   - Find trades, a trade, the traders list and others show a header with no back arrow when there's no history.
   - This is app-wide, not specific to Trading.
   - **Suggestion:** one shared header fallback, "back, or go to the parent tab". Do it as its own change across the app, not screen by screen.
2. **Find trades "On your ISO" cards at 320.**
   - "For trade · 2 coll…" is cut off.
   - **Suggestion:** shorten it to "2 for trade" on these small cards. The full wording stays on the traders page.
3. **£/$ toggle on Price trade pins.**
   - The buttons are 40×36, below the 44 pt minimum.
   - **Suggestion:** make them 44 high with the same width. It's a one-style change.
4. **"View Match" vs "View match".**
   - The traders list says "View Match"; Find trades says "View match".
   - **Suggestion:** "View match", which matches the sentence case agreed for the board menu in #904.
5. **"For trade · 0 collectors" above "No traders yet".**
   - On a pin nobody is trading, the header count says the same thing as the empty state just below it.
   - **Suggestion:** show the count only when it's above 0.
6. **Empty Carrier and Tracking fields under "Your tracking".**
   - On a trade you've posted, they're for changing your tracking: "Save Tracking" appears once you type.
   - Empty, right under your saved tracking, they read as if it wasn't saved.
   - **Suggestion:** once tracking is saved, show the fields only behind an "Edit tracking" button.

Also seen in passing, outside Trading: on a board at 320 wide, "Select" and the sort button run together ("SelectDate a…").

## Not covered

- My listings and Sell are behind the `marketplaceListings` feature flag, which is off. That's intentional: no marketplace payments.
- Native iOS/Android behaviour: the keyboard over the chat and tracking fields, haptics, swipe back. Check on a device.
- Real Supabase data:
  - RLS on trades
  - two people acting on the same trade at once
  - push notifications
- The "Based on your collection" text change is covered by tests, not by a screenshot.
