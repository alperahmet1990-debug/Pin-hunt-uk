# Colour contrast (UX-049)

Every text/background pair the app documents, with its WCAG AA minimum. The
source of truth is `artifacts/pinhunt/constants/contrastPairs.ts`;
`constants/__tests__/contrastPairs.test.ts` checks every pair in light and dark
for every colour theme (see Colour themes below), and fails if this table and
the code drift apart. The ratios in the table are for Storybook, the default.

**Minimums:** body text 4.5:1. Large text (18 pt and up, or 14 pt bold and up) and
icons 3:1. When a pair fails, use a different existing token for that use.
Never change palette values without a design decision (memory note
`pinhunt-visual-direction`).

| Pair | Foreground on background | Role | Light | Dark | Used for |
|---|---|---|---|---|---|
| `ink-canvas` | homeInk on homeBackground | text | 10.20 | 14.45 | Body text and titles on the page |
| `ink-surface` | homeInk on homeSurface | text | 10.98 | 12.98 | Text on cards and sheets |
| `ink-subtle` | homeInk on homeAqua | text | 8.99 | 11.73 | Secondary button labels, chips, search fields |
| `muted-canvas` | homeMuted on homeBackground | text | 4.78 | 7.00 | Metadata and captions on the page |
| `muted-surface` | homeMuted on homeSurface | text | 5.15 | 6.28 | Metadata on cards and sheets |
| `muted-subtle` | homeMuted on homeAqua | text | **4.22** | 5.68 | Inactive segment labels, placeholders, neutral chips |
| `primary-label` | homeSurface on homeCoral | text | 4.75 | 6.11 | Primary button label |
| `text-action-canvas` | homeCoralDeep on homeBackground | text | 7.31 | 8.67 | Text buttons and links on the page |
| `text-action-surface` | homeCoralDeep on homeSurface | text | 7.87 | 7.78 | Text buttons and links on cards |
| `primary-icon` | homeCoral on homeSurface | icon | 4.75 | 6.11 | Active icons and selection marks |
| `tab-selected` | homeCoral on homeSurface | text | 4.75 | 6.11 | Selected tab icon and label in the bottom tab bar (10 pt), iOS and Android/web |
| `danger-label` | destructiveForeground on destructive | text | **4.29** | **4.29** | Destructive button label (15 pt bold) |
| `danger-text` | destructive on homeSurface | text | **4.29** | **3.54** | Error messages and "Delete" rows |
| `treasure-warm` | homeSandInk on homeWarmSurface | text | 6.23 | 5.76 | Official callouts, seed-record banner |
| `treasure-surface` | homeSandInk on homeSurface | text | 7.30 | 6.13 | LE and completion accents on cards |
| `hero-title-deep` | homeHeroOn on homeHeroFillEnd | large | 7.87 | 7.78 | Home "Find a pin" card title (17 pt bold) |
| `hero-title` | homeHeroOn on homeHeroFill | large | 4.75 | 6.11 | Home "Find a pin" card title (17 pt bold) |
| `hero-subtitle` | homeHeroOn on homeHeroFill | text | 4.75 | 6.11 | Home "Find a pin" card detail (12 pt) |
| `collect-title` | homeCollectText on homeTeal | text | 9.92 | 12.49 | Continue Collecting set name |
| `collect-detail` | homeHeroMuted on homeTeal | text | 9.32 | 11.73 | Continue Collecting "3 of 5 collected" |
| `teal-icon` | homeTealSoft on homeSurface | icon | 6.73 | **1.70** | Community shortcut and "Based on your collection" icons |
| `owned-marker` | homeSurface on owned | icon | 3.38 | 4.49 | Owned tick on pin tiles |
| `wanted-marker` | homeSurface on wanted | icon | 3.14 | 4.83 | ISO bookmark on pin tiles |
| `trade-marker` | homeSurface on forTrade | icon | 4.34 | 3.50 | For Trade arrows on pin tiles |

Bold ratios are below the minimum: these are the known gaps below.

## Known gaps (need a design decision)

`KNOWN_CONTRAST_GAPS` in the same file lists these. The test fails if any of
them gets worse, and asks for the entry to be removed once it passes.

1. **Muted labels on the subtle surface, light mode** (`muted-subtle`: 4.22:1).
   This covers inactive segment labels (12.5 pt bold), placeholders and neutral chips.
   Options:
   - (a) Use `homeInk` for inactive segment labels.
   - (b) Accept 4.2:1 for placeholders only.
2. **Destructive red** (`danger-label` 4.29:1, `danger-text` 3.54–4.29:1).
   There's no deeper red token yet. Options:
   - (a) Add a deeper red. This is a palette decision.
   - (b) Make destructive labels 16 pt bold or larger, so the 3:1 large-text rule applies to the button. Error text would still need (a).
3. **Teal accent icons, dark mode** (`teal-icon`: 1.70:1).
   The Community shortcut and the Find Trades "Based on your collection" icons are almost invisible on dark cards.
   Options:
   - (a) In dark mode, use `homeMuted` or `homeCoral` for these icons.
   - (b) Lighten the dark-mode `homeTealSoft`. This is a palette change.

The destructive red is shared by every colour theme, so the other themes list
the same `danger-label` and `danger-text` gaps (3.7–4.4:1).

## Colour themes

Collectors can choose a colour theme in Settings › Appearance: Storybook (the
default), Castle Dusk, Noir & Gold, Neon Arcade, Classic Shorts, Rosy Bow
Dots, Sailor Blue, Turtleneck Orange or Blossom Bow (`COLOUR_THEMES` in
`constants/colors.ts`). Each theme replaces only the `home*` tokens, in light
and dark; status colours and `destructive` are the same everywhere. Every pair
above is tested in every theme. Apart from the shared red, the other themes
have no known gaps.

The Home "Find a pin" card has its own tokens: `homeHeroFill` and
`homeHeroFillEnd` for the gradient, `homeHeroOn` for its words and icon, and
optional `homeHeroStripe` (a bottom edge) and `homeHeroDots` (polka dots,
`components/PolkaDots.tsx`). They default to the primary pair with
`homeSurface` on it, so only themes that set them look different. Turtleneck
Orange and Blossom Bow use them for a bright card with dark words in light
mode, while their buttons keep a deeper shade that white labels read on.

Primary buttons label their text in `homeSurface`, which is white on a dark
button in light mode and dark on a light button in dark mode. Don't use
`homeHeroText` (always near-white) on `homeCoral`: in a theme with a light
dark-mode button, such as Noir & Gold, it would be white on white.

## Fixed with colour themes

- **Home hero in dark mode** (`hero-title-deep`, `hero-title`, `hero-subtitle`, 1.9–2.4:1) and **hero subtitle in light mode** (4.26:1).
  The Home "Find a pin" card already labels the gradient in `homeSurface`; the pairs now check that, and the 18 collector buttons (plus admin ones) that still used `homeHeroText` on `homeCoral` were moved to `homeSurface`.

## Fixed in UX-049

- **Continue Collecting "3 of 5 collected"** used `homeAqua` on `homeTeal`, which is about 1:1 in dark mode (invisible).
  It now uses `homeHeroMuted`: 9.3:1 in light and 11.7:1 in dark.

## Fixed in UX-062 (#277)

- **Deep teal type in Dark Side.** `homeTeal` is near-black (#103138) in dark mode, but it was used as a text and icon colour in about 15 places, which were all close to invisible on dark cards. Examples: the board's "Auto-updated from your collection" chip and its Edit button, the collector-value line on Pin detail, the market value "Show more" toggle, `Chip` and `SegmentedControl` in the `teal` tone, and the admin research review. They now use `homeInk`, which is the same #16424A in Light Side (so nothing changes there) and near-white in Dark Side. `homeTeal` stays a fill colour only. `constants/__tests__/tealText.test.js` fails if it's used for text or an icon again.
