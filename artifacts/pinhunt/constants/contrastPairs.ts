/**
 * Every documented text/background pair (UX-049, #158), checked in light and
 * dark for every colour theme in constants/colors.ts `COLOUR_THEMES` by
 * constants/__tests__/contrastPairs.test.ts and listed in
 * docs/design/colour-contrast.md.
 *
 * WCAG AA: 'text' needs 4.5:1; 'large' (≥ 18 pt, or ≥ 14 pt bold) and
 * 'icon' need 3:1. When a pair fails, choose a different existing token for
 * that use — never change palette values without a design decision.
 */
import type { Palette, PaletteId } from './colors';

export type ContrastRole = 'text' | 'large' | 'icon';
type Token = keyof Palette;

export interface ContrastPair {
  id: string;
  fg: Token;
  bg: Token;
  role: ContrastRole;
  /** Where the pair is used. */
  use: string;
}

export const MIN_RATIO: Record<ContrastRole, number> = { text: 4.5, large: 3, icon: 3 };

export const CONTRAST_PAIRS: ContrastPair[] = [
  // Body text
  { id: 'ink-canvas', fg: 'homeInk', bg: 'homeBackground', role: 'text', use: 'Body text and titles on the page' },
  { id: 'ink-surface', fg: 'homeInk', bg: 'homeSurface', role: 'text', use: 'Text on cards and sheets' },
  { id: 'ink-subtle', fg: 'homeInk', bg: 'homeAqua', role: 'text', use: 'Secondary button labels, chips, search fields' },
  { id: 'muted-canvas', fg: 'homeMuted', bg: 'homeBackground', role: 'text', use: 'Metadata and captions on the page (11–13 pt)' },
  { id: 'muted-surface', fg: 'homeMuted', bg: 'homeSurface', role: 'text', use: 'Metadata on cards and sheets' },
  { id: 'muted-subtle', fg: 'homeMuted', bg: 'homeAqua', role: 'text', use: 'Inactive segment labels, placeholders, neutral chips' },
  // Actions
  { id: 'primary-label', fg: 'homeSurface', bg: 'homeCoral', role: 'text', use: 'Primary button label' },
  { id: 'text-action-canvas', fg: 'homeCoralDeep', bg: 'homeBackground', role: 'text', use: 'Text buttons and links on the page' },
  { id: 'text-action-surface', fg: 'homeCoralDeep', bg: 'homeSurface', role: 'text', use: 'Text buttons and links on cards' },
  { id: 'primary-icon', fg: 'homeCoral', bg: 'homeSurface', role: 'icon', use: 'Active icons and selection marks' },
  { id: 'tab-selected', fg: 'homeCoral', bg: 'homeSurface', role: 'text', use: 'Selected tab icon and label in the bottom tab bar (10 pt), iOS and Android/web' },
  { id: 'danger-label', fg: 'destructiveForeground', bg: 'destructive', role: 'text', use: 'Destructive button label (15 pt bold)' },
  { id: 'danger-text', fg: 'destructive', bg: 'homeSurface', role: 'text', use: 'Error messages and "Delete" rows' },
  // Treasure (plum)
  { id: 'treasure-warm', fg: 'homeSandInk', bg: 'homeWarmSurface', role: 'text', use: 'Official callouts and seed-record banner' },
  { id: 'treasure-surface', fg: 'homeSandInk', bg: 'homeSurface', role: 'text', use: 'LE and completion accents on cards' },
  // Home "Find a pin" card (text sits over the HeroFill → HeroFillEnd gradient,
  // the theme's primary pair unless it sets its own)
  { id: 'hero-title-deep', fg: 'homeHeroOn', bg: 'homeHeroFillEnd', role: 'large', use: 'Home "Find a pin" card title (17 pt bold)' },
  { id: 'hero-title', fg: 'homeHeroOn', bg: 'homeHeroFill', role: 'large', use: 'Home "Find a pin" card title (17 pt bold)' },
  { id: 'hero-subtitle', fg: 'homeHeroOn', bg: 'homeHeroFill', role: 'text', use: 'Home "Find a pin" card detail (12 pt)' },
  // Continue Collecting card
  { id: 'collect-title', fg: 'homeCollectText', bg: 'homeTeal', role: 'text', use: 'Continue Collecting set name' },
  { id: 'collect-detail', fg: 'homeHeroMuted', bg: 'homeTeal', role: 'text', use: 'Continue Collecting "3 of 5 collected" (11 pt)' },
  // Accent icons
  { id: 'teal-icon', fg: 'homeTealSoft', bg: 'homeSurface', role: 'icon', use: 'Community shortcut and "Based on your collection" icons' },
  // Status markers (white glyph on a status colour)
  { id: 'owned-marker', fg: 'homeSurface', bg: 'owned', role: 'icon', use: 'Owned tick on pin tiles' },
  { id: 'wanted-marker', fg: 'homeSurface', bg: 'wanted', role: 'icon', use: 'ISO bookmark on pin tiles' },
  { id: 'trade-marker', fg: 'homeSurface', bg: 'forTrade', role: 'icon', use: 'For Trade arrows on pin tiles' },
];

/**
 * Pairs that fail today and need a design decision (a different token for
 * that use, or a palette change). Listed so they're visible, not hidden: the
 * test fails if one gets worse, and asks for its removal here once it passes.
 * `palette` defaults to Storybook.
 */
export const KNOWN_CONTRAST_GAPS: Array<{ id: string; scheme: 'light' | 'dark'; palette?: PaletteId; recorded: number; note: string }> = [
  // Storybook
  { id: 'muted-subtle', scheme: 'light', recorded: 4.22, note: 'Inactive segment labels are 12.5 pt bold, so the 4.5:1 body rule applies' },
  { id: 'danger-label', scheme: 'light', recorded: 4.29, note: '15 pt bold is just under the large-text size' },
  { id: 'danger-label', scheme: 'dark', recorded: 4.29, note: 'Same red in dark mode' },
  { id: 'danger-text', scheme: 'light', recorded: 4.29, note: 'Error and Delete text on cards' },
  { id: 'danger-text', scheme: 'dark', recorded: 3.54, note: 'Error and Delete text on dark cards' },
  { id: 'teal-icon', scheme: 'dark', recorded: 1.70, note: 'Dark teal icon on a dark card' },
  // The destructive red is shared by every theme, so its gaps repeat there.
  ...(['castleDusk', 'noirGold', 'neonArcade', 'classicShorts', 'rosyBowDots', 'sailorBlue', 'turtleneckOrange', 'blossomBow'] as const).flatMap(palette => [
    { id: 'danger-label', scheme: 'light' as const, palette, recorded: 4.29, note: 'Shared destructive red' },
    { id: 'danger-label', scheme: 'dark' as const, palette, recorded: 4.29, note: 'Shared destructive red' },
    { id: 'danger-text', scheme: 'light' as const, palette, recorded: 4.29, note: 'Shared destructive red on white cards' },
  ]),
  { id: 'danger-text', scheme: 'dark', palette: 'castleDusk', recorded: 3.74, note: 'Shared destructive red on dark cards' },
  { id: 'danger-text', scheme: 'dark', palette: 'noirGold', recorded: 4.30, note: 'Shared destructive red on dark cards' },
  { id: 'danger-text', scheme: 'dark', palette: 'neonArcade', recorded: 4.37, note: 'Shared destructive red on dark cards' },
  { id: 'danger-text', scheme: 'dark', palette: 'classicShorts', recorded: 4.16, note: 'Shared destructive red on dark cards' },
  { id: 'danger-text', scheme: 'dark', palette: 'rosyBowDots', recorded: 4.11, note: 'Shared destructive red on dark cards' },
  { id: 'danger-text', scheme: 'dark', palette: 'sailorBlue', recorded: 3.82, note: 'Shared destructive red on dark cards' },
  { id: 'danger-text', scheme: 'dark', palette: 'turtleneckOrange', recorded: 4.00, note: 'Shared destructive red on dark cards' },
  { id: 'danger-text', scheme: 'dark', palette: 'blossomBow', recorded: 3.73, note: 'Shared destructive red on dark cards' },
];
