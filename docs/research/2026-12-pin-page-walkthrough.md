# Pin page walk-through (4–5 Dec 2026)

What was tested, what was fixed, and what needs a decision. Branch `claude/clever-darwin-or3uch`.

## How it was tested

- The Expo web build in demo mode (no Supabase, mock data), driven with a headless browser using real taps.
- Pins in every collection state:
  - `dp-001`: owned ×2, in a board, with set-mates, a location and a community price
  - `dp-003`: owned, LE 2500
  - `dp-004`: For Trade
  - `dp-006`: ISO
  - `dp-009`: not collected
- Sizes: 390×844 and 320×568, light and dark.
- Price-check API answers were mocked: live refresh on, sold requests on, "pending" then "no sales".
- Checked on every pin: console errors, layout overflow, unlabelled or small tap targets.
- Interactions exercised:
  - every button, sheet and link on the page, and Back after each
  - currency switch both ways, and carry-over to the next pin
  - price entry with bad input
  - removing a pin from the collection, double-tapping ISO
  - an unknown pin id

**Clean:** no runtime errors, no horizontal overflow, every control has a spoken name, and all navigation returns to the pin.

## Fixed

| What | Before | After |
|---|---|---|
| UK £ / US $ switch | Did nothing on device. React Compiler memoised `usePriceCurrency`, so the hook kept returning the old currency. | Reads through `useSyncExternalStore`. A test compiles the hook with the compiler and checks the switch. |
| Decimal comma in "Your price" | "12,50" saved as **£1,250**, inflating the community price. Also affected "Price my trade pins". | "12,50" is 12.50. Other commas must group thousands ("1,200"). |
| Invalid price | Save greyed out with no reason. | "Enter a price above 0, like 12 or 12.50." shows as you type. |
| "Pin not found." opened from a link | Go Back did nothing (no history). | Goes Home, like the header's back. |
| Value card button | "Own this pin? Add your price", but only owners ever see it. | "Add your price". |
| Other Collectors | Your own For Trade copy counted as another collector. "Be the first" was said to people who don't have the pin. | You are left out of the count (as on the Traders screen). The line reads "Only yours so far", "No traders yet — be the first" (you own it) or "No one is offering this yet". |
| Check price | After a successful check the same button reappeared with no confirmation. | "Updated with live eBay listings just now." |
| Details | "Edition Type: Open Edition" above "Edition Size: Open Edition". "LE 2500" above "2,500". | Edition Type is hidden only when it repeats Edition Size. Display only. |
| US view, no US prices | Two empty dashed boxes. | One line: "No US prices for this pin yet", and why. |

## Needs a decision

1. **Two UK £ / US $ switches.**
   - The "Recent sold prices" card and the VALUE card each have one. They control the same setting, so tapping one moves both, but they look independent.
   - Suggest one switch for the whole value area, or merging the two cards (the per-market redesign in #410).
2. **The switch carries to the next pin.**
   - Switching to US $ and then opening another pin keeps US $. That is by design (a session "peek", HM-04), but it can surprise.
   - Option: reset to the home market on each pin.
3. **"Find a Trade" and "Other Collectors" go to the same screen.**
   - Fine as a shortcut, but one could do something different, for example start a trade request when someone has it.
4. **The ISO button reads the same on and off.**
   - "On your ISO" uses the same style as "Add to ISO", and tapping it removes the pin with no confirmation or undo.
   - Suggest a filled or tinted "on" state and an undo toast.
5. **Three numbers in the VALUE card can disagree.**
   - Example: catalogue estimate £18, community price £14, asking price £12.
   - Each is labelled, but there is no hint which to trust. Consider a short "Which price?" explainer, or moving the catalogue estimate into Details.
6. **Retail price is always in £.** US collectors see "£14.99".
   - Leave it if the catalogue only stores UK retail prices; otherwise label it "UK retail".

## Not covered

- Native iOS/Android behaviour: keyboard over the price sheet, haptics, Liquid Glass tabs, safe areas. Check on a device.
- Real Supabase data: Pin & Pop attribution text, photo credits (migrations 092/099), real trader lists.

## React Compiler audit (whole app)

The switch bug came from React Compiler (`experiments.reactCompiler` in `app.json`) caching a hook that read a module variable. Jest doesn't run the compiler, so tests passed while the app was broken. I compiled all 195 app source files with the compiler and looked for the same pattern.

- **What was checked:**
  - every module-level variable read during render
  - every call the compiler caches with no inputs
  - every `useMemo`/`useCallback` whose listed inputs the compiler drops
- **Fixed: home market on first load.**
  - The home market was set in an effect, after screens had already rendered. A US collector's first screens formatted dates and money as UK, and the compiler kept those results.
  - Now set before the profile reaches screens (`ProfileContext`, `applyMarket`). Test: `__tests__/profileHomeMarketTiming.test.tsx`.
- **Safe:**
  - Cached no-input calls are all static: setup helpers, contact lines, `Platform.select`.
  - Other module state is read in effects or callbacks, not during render.
  - `useCoverageFor` (admin coverage) is skipped by the compiler because of its lint-suppression comment, so it runs as written. The same goes for 285 other functions the compiler skips; they behave as before.
- **Fixed: changing your home market mid-session.**
  - Screens already open kept dates in the old format until you left them, because each date was formatted without the market as an input.
  - Every date and number formatted for display now takes the market from `useFormatMarket()` (32 calls; 30 screens, components and helpers changed), so open screens update at once without being reloaded.
  - A test compiles a component with React Compiler and shows the date stuck without the market and following it with the market.

### The check that keeps it fixed

`__tests__/compilerSafety.test.js` runs with the app tests, so CI fails when any of these comes back. Run it alone with `node artifacts/pinhunt/scripts/lib/compilerSafety.js`.

- **module-state:** a component or hook reads a reassigned module variable during render. Fix: `useSyncExternalStore`. It flags the old `usePriceCurrency` code that broke the switch.
- **market:** `formatDate`, `formatDayMonth` or `localeFor` called without the market, or `formatMarket()` read outside the two hooks allowed to. Fix: `useFormatMarket()`.
- **Allowed:** reads inside `useState`/`useRef` first values, which React uses on mount only. Anything else needs a `compiler-safe:` comment with the reason; two hooks have one.
- **Not covered:** money. `formatMoney` takes its number style from the currency for £ and $; only other currencies fall back to the home market.
- **clock:** `Date.now()` or `new Date()` read during render, directly, inside `.map`, or through a helper (same file or imported). Fix: take the time from `useNow()` and pass it in.
  - Found and fixed: "5m ago" labels in Community, posts, comments, Messages, moderation and events; "updated N days ago" on the value card; "recently active" on Collectors Nearby. These stayed frozen until the data reloaded.
  - `useNow()` gives the time in 30-second steps from one shared timer, which runs only while something on screen uses it.
