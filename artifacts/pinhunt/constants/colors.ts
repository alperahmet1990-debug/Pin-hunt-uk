const colors = {
  light: {
    // ── Golden Era palette (legacy) ─────────────────────────────────────────
    // Warm amber-honey tones from before Storybook. No shared component uses
    // these any more (UX-038b, #151); some older screens (admin, forms) still
    // do. Don't use them in new code: use the Storybook `home*` tokens or
    // `useColors().tokens`. The status colours below (owned, wanted,
    // forTrade) are current and shared by both palettes.
    text: '#2D1800',
    tint: '#E07800',
    background: '#FFF8EE',
    foreground: '#2D1800',
    card: '#FFFFFF',
    cardForeground: '#2D1800',
    primary: '#E07800',
    primaryForeground: '#FFFFFF',
    // Gradient pair for scan button, hero banners, active pills
    primaryGradientStart: '#FFC84A',
    primaryGradientEnd: '#E07800',
    secondary: '#FFF0D0',
    secondaryForeground: '#5C3A00',
    muted: '#FFF0D0',
    mutedForeground: '#B08040',
    accent: '#3A5FA0',
    accentForeground: '#FFFFFF',
    destructive: '#D9463E',
    destructiveForeground: '#FFFFFF',
    border: '#F0E0C0',
    input: '#F0E0C0',
    // Semantic status colours
    owned: '#2D9E6B',
    wanted: '#D97832',
    forTrade: '#5B6EE8',
    gold: '#E07800',
    // ── Storybook palette (collector app-wide, formerly Sea Glass & Coral) ──
    // Warm ivory canvas, white surfaces, deep teal type, dusty lavender for
    // selection, muted periwinkle for primary actions, plum reserved for
    // treasure moments (LE badges, set completion, "official" callouts).
    // Token names kept as `home*` for compatibility with existing call sites.
    homeBackground: '#FAF6F0',
    homeSurface: '#FFFFFF',
    homeInk: '#16424A',
    homeMuted: '#6E6B80',
    homeLine: '#E9E2ED',
    homeAqua: '#E9E7F3',
    homeCoral: '#6C6FA0',
    homeCoralDeep: '#4C4E78',
    homeSand: '#8C3A5C',
    homeSandInk: '#8C3A5C',
    homeTeal: '#16424A',
    homeTealSoft: '#3E6169',
    homeWarmSurface: '#F5EAF0',
    homeWarmLine: '#E3C9D6',
    homeHeroText: '#FBFAFF',
    homeHeroMuted: '#F0EAF7',
    homeHeroSubtitle: '#F5F1FA',
    homeCollectText: '#F5F2FA',
    homeShadow: '#3A2E42',
    // Home "Find a pin" card. Most themes fill it with the primary
    // pair and put `homeSurface` labels on it; a theme can give it its own
    // fill and label colour, a stripe along the bottom edge, or polka dots
    // ('' = none).
    homeHeroFill: '#6C6FA0',
    homeHeroFillEnd: '#4C4E78',
    homeHeroOn: '#FFFFFF',
    homeHeroStripe: '',
    homeHeroDots: '',
  },
  dark: {
    text: '#EDE8DF',
    tint: '#D4AC54',
    background: '#0E0E1A',
    foreground: '#EDE8DF',
    card: '#1A1A2E',
    cardForeground: '#EDE8DF',
    primary: '#D4AC54',
    primaryForeground: '#0E0E1A',
    primaryGradientStart: '#D4AC54',
    primaryGradientEnd: '#A87730',
    secondary: '#222236',
    secondaryForeground: '#EDE8DF',
    muted: '#222236',
    mutedForeground: '#9494A8',
    accent: '#5B80D4',
    accentForeground: '#FFFFFF',
    destructive: '#D9463E',
    destructiveForeground: '#FFFFFF',
    border: '#2A2A40',
    input: '#2A2A40',
    // Semantic status colours (same in both schemes)
    owned: '#2D9E6B',
    wanted: '#D97832',
    forTrade: '#5B6EE8',
    gold: '#D4AC54',
    // ── Storybook palette (collector app-wide, formerly Sea Glass & Coral) ──
    homeBackground: '#1B1B2E',
    homeSurface: '#242438',
    homeInk: '#EEECF6',
    homeMuted: '#A7A4BE',
    homeLine: '#34344A',
    homeAqua: '#2B2B44',
    homeCoral: '#9EA0D6',
    homeCoralDeep: '#B3B6E8',
    homeSand: '#D98FAE',
    homeSandInk: '#D98FAE',
    homeTeal: '#103138',
    homeTealSoft: '#2C4F55',
    homeWarmSurface: '#3A2430',
    homeWarmLine: '#6B3F52',
    homeHeroText: '#FBFAFF',
    homeHeroMuted: '#F0EAF7',
    homeHeroSubtitle: '#F5F1FA',
    homeCollectText: '#F5F2FA',
    homeShadow: '#000000',
    homeHeroFill: '#9EA0D6',
    homeHeroFillEnd: '#B3B6E8',
    homeHeroOn: '#242438',
    homeHeroStripe: '',
    homeHeroDots: '',
  },
  radius: 16,
};

export type Palette = typeof colors.light;

// ── Colour themes (palette picker, Settings › Appearance) ──────────────────
// Storybook (above) is the default and the approved PinHunt look. The others
// are optional themes a collector can choose. Each starts from Storybook and
// replaces only the collector-facing `home*` tokens, so legacy tokens, status
// colours (owned / wanted / forTrade) and `destructive` stay identical in
// every theme. Every theme is checked by constants/__tests__/contrastPairs.test.ts
// in light and dark.

export type PaletteId =
  | 'storybook' | 'castleDusk' | 'noirGold' | 'neonArcade'
  | 'classicShorts' | 'rosyBowDots' | 'sailorBlue' | 'turtleneckOrange' | 'blossomBow';

export const DEFAULT_PALETTE_ID: PaletteId = 'storybook';

type HomeTokens = Pick<Palette,
  | 'homeBackground' | 'homeSurface' | 'homeInk' | 'homeMuted' | 'homeLine' | 'homeAqua'
  | 'homeCoral' | 'homeCoralDeep' | 'homeSand' | 'homeSandInk' | 'homeTeal' | 'homeTealSoft'
  | 'homeWarmSurface' | 'homeWarmLine' | 'homeHeroText' | 'homeHeroMuted' | 'homeHeroSubtitle'
  | 'homeCollectText' | 'homeShadow'>
  & Partial<Pick<Palette, 'homeHeroFill' | 'homeHeroFillEnd' | 'homeHeroOn' | 'homeHeroStripe' | 'homeHeroDots'>>;

/** By default the "Find a pin" card uses the theme's own primary pair, plain. */
const themed = (base: Palette, home: HomeTokens): Palette => ({
  ...base,
  homeHeroFill: home.homeCoral,
  homeHeroFillEnd: home.homeCoralDeep,
  homeHeroOn: home.homeSurface,
  homeHeroStripe: '',
  homeHeroDots: '',
  ...home,
});

export interface ColourTheme {
  id: PaletteId;
  label: string;
  /** One line for the picker. */
  description: string;
  light: Palette;
  dark: Palette;
}

export const COLOUR_THEMES: Record<PaletteId, ColourTheme> = {
  storybook: {
    id: 'storybook',
    label: 'Storybook',
    description: 'Ivory, deep teal and periwinkle, with plum for treasures. The PinHunt classic.',
    light: colors.light,
    dark: colors.dark as Palette,
  },
  castleDusk: {
    id: 'castleDusk',
    label: 'Castle Dusk',
    description: 'Twilight blue and rose pink, like the sky just before the fireworks.',
    light: themed(colors.light, {
      homeBackground: '#F5F3FB', homeSurface: '#FFFFFF', homeInk: '#1B2250', homeMuted: '#5C6082',
      homeLine: '#E3E2F0', homeAqua: '#E6E9F8', homeCoral: '#2D3A8C', homeCoralDeep: '#1E2868',
      homeSand: '#B02D6B', homeSandInk: '#B02D6B', homeTeal: '#1B2250', homeTealSoft: '#3B4A8A',
      homeWarmSurface: '#FCE6F0', homeWarmLine: '#F2C2D7', homeHeroText: '#FBFAFF', homeHeroMuted: '#EDEAF7',
      homeHeroSubtitle: '#F3F1FA', homeCollectText: '#F5F3FB', homeShadow: '#1B2250',
    }),
    dark: themed(colors.dark as Palette, {
      homeBackground: '#0F1433', homeSurface: '#181E45', homeInk: '#F1F0FA', homeMuted: '#A9ACCB',
      homeLine: '#2A3163', homeAqua: '#212856', homeCoral: '#8C9BF2', homeCoralDeep: '#B2BDF7',
      homeSand: '#FF8FC0', homeSandInk: '#FF8FC0', homeTeal: '#232B6B', homeTealSoft: '#7C88D6',
      homeWarmSurface: '#3A1830', homeWarmLine: '#6E2D58', homeHeroText: '#FBFAFF', homeHeroMuted: '#EDEAF7',
      homeHeroSubtitle: '#F3F1FA', homeCollectText: '#F5F3FB', homeShadow: '#000000',
    }),
  },
  noirGold: {
    id: 'noirGold',
    label: 'Noir & Gold',
    description: 'Black and white with gold for treasures, so your pins bring the colour.',
    light: themed(colors.light, {
      homeBackground: '#F7F7F5', homeSurface: '#FFFFFF', homeInk: '#0A0A0A', homeMuted: '#5C5C5C',
      homeLine: '#E2E2E0', homeAqua: '#EDEDEB', homeCoral: '#0A0A0A', homeCoralDeep: '#333333',
      homeSand: '#8A6400', homeSandInk: '#8A6400', homeTeal: '#1A1A1A', homeTealSoft: '#4A4A4A',
      homeWarmSurface: '#FAF0D7', homeWarmLine: '#E8D39C', homeHeroText: '#FFFFFF', homeHeroMuted: '#EDEDED',
      homeHeroSubtitle: '#F5F5F5', homeCollectText: '#FAFAFA', homeShadow: '#000000',
    }),
    dark: themed(colors.dark as Palette, {
      homeBackground: '#000000', homeSurface: '#141414', homeInk: '#FFFFFF', homeMuted: '#A3A3A3',
      homeLine: '#2A2A2A', homeAqua: '#1F1F1F', homeCoral: '#F2F2F2', homeCoralDeep: '#FFFFFF',
      homeSand: '#E8C063', homeSandInk: '#E8C063', homeTeal: '#262626', homeTealSoft: '#8A8A8A',
      homeWarmSurface: '#2B230F', homeWarmLine: '#5C4A1E', homeHeroText: '#FFFFFF', homeHeroMuted: '#EDEDED',
      homeHeroSubtitle: '#F5F5F5', homeCollectText: '#FAFAFA', homeShadow: '#000000',
    }),
  },
  neonArcade: {
    id: 'neonArcade',
    label: 'Neon Arcade',
    description: 'Hot magenta and cyan. Dark mode glows on deep violet.',
    light: themed(colors.light, {
      homeBackground: '#F1EBFF', homeSurface: '#FFFFFF', homeInk: '#1A0B3D', homeMuted: '#5B4F78',
      homeLine: '#DED3FA', homeAqua: '#E6F9FD', homeCoral: '#C2007A', homeCoralDeep: '#940060',
      homeSand: '#006B8F', homeSandInk: '#006B8F', homeTeal: '#1A0B3D', homeTealSoft: '#5B3FA0',
      homeWarmSurface: '#DDF4FB', homeWarmLine: '#A6DEEF', homeHeroText: '#FFFFFF', homeHeroMuted: '#F3EAFF',
      homeHeroSubtitle: '#FAF5FF', homeCollectText: '#FAF5FF', homeShadow: '#1A0B3D',
    }),
    dark: themed(colors.dark as Palette, {
      homeBackground: '#0D0221', homeSurface: '#170736', homeInk: '#F6F0FF', homeMuted: '#ADA0D0',
      homeLine: '#2E1A5C', homeAqua: '#22104A', homeCoral: '#FF4FB8', homeCoralDeep: '#FF85CF',
      homeSand: '#3DE8FF', homeSandInk: '#3DE8FF', homeTeal: '#2A0E5E', homeTealSoft: '#9A7FE0',
      homeWarmSurface: '#0A2A3A', homeWarmLine: '#145A6E', homeHeroText: '#FFFFFF', homeHeroMuted: '#F3EAFF',
      homeHeroSubtitle: '#FAF5FF', homeCollectText: '#FAF5FF', homeShadow: '#000000',
    }),
  },
  classicShorts: {
    id: 'classicShorts',
    label: 'Classic Shorts',
    description: 'Bright red, black and sunny yellow. Bold and timeless.',
    light: themed(colors.light, {
      homeBackground: '#FFF8EC', homeSurface: '#FFFFFF', homeInk: '#141414', homeMuted: '#5E5650',
      homeLine: '#EEE3D2', homeAqua: '#FFF0C7', homeCoral: '#C8102E', homeCoralDeep: '#9E0B22',
      homeSand: '#7A5A00', homeSandInk: '#7A5A00', homeTeal: '#141414', homeTealSoft: '#C8102E',
      homeWarmSurface: '#FFF3CC', homeWarmLine: '#F2D98A', homeHeroText: '#FFFFFF', homeHeroMuted: '#F2F2F2',
      homeHeroSubtitle: '#FAFAFA', homeCollectText: '#FFF8EC', homeShadow: '#141414',
    }),
    dark: themed(colors.dark as Palette, {
      homeBackground: '#0B0B0B', homeSurface: '#1A1716', homeInk: '#FFF8EC', homeMuted: '#B3A9A0',
      homeLine: '#2E2926', homeAqua: '#2A2416', homeCoral: '#FF5A4E', homeCoralDeep: '#FF8A80',
      homeSand: '#FFD23F', homeSandInk: '#FFD23F', homeTeal: '#3A1212', homeTealSoft: '#FF8A80',
      homeWarmSurface: '#2B2410', homeWarmLine: '#5C4A1E', homeHeroText: '#FFFFFF', homeHeroMuted: '#F2F2F2',
      homeHeroSubtitle: '#FAFAFA', homeCollectText: '#FFF8EC', homeShadow: '#000000',
    }),
  },

  // Red and white polka dots on the "Find a pin" card, which keeps the red in
  // dark mode; buttons use a lighter red there so their dark labels read.
  rosyBowDots: {
    id: 'rosyBowDots',
    label: 'Rosy Bow Dots',
    description: 'Bright red with big white polka dots, black and a yellow trim.',
    light: themed(colors.light, {
      homeBackground: '#FFFFFF', homeSurface: '#FFFFFF', homeInk: '#111111', homeMuted: '#5A5050',
      homeLine: '#F1E1E1', homeAqua: '#FDE2E3', homeCoral: '#D7141C', homeCoralDeep: '#A80F16',
      homeSand: '#6B5A00', homeSandInk: '#6B5A00', homeTeal: '#111111', homeTealSoft: '#D7141C',
      homeWarmSurface: '#FFF8C4', homeWarmLine: '#EBDC6A', homeHeroText: '#FFFFFF', homeHeroMuted: '#E6E6E6',
      homeHeroSubtitle: '#FFFFFF', homeCollectText: '#FFFFFF', homeShadow: '#111111',
      // "Find a pin" card
      homeHeroDots: '#FFFFFF',
    }),
    dark: themed(colors.dark as Palette, {
      homeBackground: '#0E0E0E', homeSurface: '#1B1818', homeInk: '#FFF5F5', homeMuted: '#C4B2B2',
      homeLine: '#332B2B', homeAqua: '#3A1517', homeCoral: '#FF5A5F', homeCoralDeep: '#FF8A8F',
      homeSand: '#F2D600', homeSandInk: '#F2D600', homeTeal: '#3A1517', homeTealSoft: '#FF8A8F',
      homeWarmSurface: '#2A2608', homeWarmLine: '#57501A', homeHeroText: '#FFFFFF', homeHeroMuted: '#E6E6E6',
      homeHeroSubtitle: '#FFFFFF', homeCollectText: '#FFF5F5', homeShadow: '#000000',
      // "Find a pin" card
      homeHeroFill: '#D7141C', homeHeroFillEnd: '#B80F17', homeHeroOn: '#FFFFFF', homeHeroDots: '#FFFFFF',
    }),
  },

  // A yellow stripe along the bottom of the "Find a pin" card.
  sailorBlue: {
    id: 'sailorBlue',
    label: 'Sailor Blue',
    description: 'Bright sailor blue and white, with yellow trim and a red bow.',
    light: themed(colors.light, {
      homeBackground: '#F7FBFF', homeSurface: '#FFFFFF', homeInk: '#0E1B2E', homeMuted: '#4A5B70',
      homeLine: '#DCE8F5', homeAqua: '#DCEBFA', homeCoral: '#1B74C5', homeCoralDeep: '#145A9C',
      homeSand: '#7A5400', homeSandInk: '#7A5400', homeTeal: '#0F2F5C', homeTealSoft: '#1B74C5',
      homeWarmSurface: '#FFF4CC', homeWarmLine: '#FFC72C', homeHeroText: '#FFFFFF', homeHeroMuted: '#E9F1FB',
      homeHeroSubtitle: '#FFFFFF', homeCollectText: '#FFFFFF', homeShadow: '#0E1B2E',
      // "Find a pin" card
      homeHeroStripe: '#FFC72C',
    }),
    dark: themed(colors.dark as Palette, {
      homeBackground: '#081424', homeSurface: '#0F2036', homeInk: '#EEF4FB', homeMuted: '#A8B8CC',
      homeLine: '#22385A', homeAqua: '#16304F', homeCoral: '#4FA3F0', homeCoralDeep: '#8CC4F7',
      homeSand: '#FFC72C', homeSandInk: '#FFD45C', homeTeal: '#12305A', homeTealSoft: '#8CC4F7',
      homeWarmSurface: '#2E2508', homeWarmLine: '#5E4C12', homeHeroText: '#FFFFFF', homeHeroMuted: '#DCEBFA',
      homeHeroSubtitle: '#EEF4FB', homeCollectText: '#EEF4FB', homeShadow: '#000000',
      // "Find a pin" card
      homeHeroStripe: '#FFC72C',
    }),
  },

  // The "Find a pin" card is the bright orange with near-black labels; buttons
  // use a deeper orange that white labels read on.
  turtleneckOrange: {
    id: 'turtleneckOrange',
    label: 'Turtleneck Orange',
    description: 'Orange and black, with bright sky blue, a lime hat trim and brown shoes.',
    light: themed(colors.light, {
      homeBackground: '#FFFCF7', homeSurface: '#FFFFFF', homeInk: '#161616', homeMuted: '#7A4A26',
      homeLine: '#EFE4D8', homeAqua: '#FFE3CF', homeCoral: '#B5531A', homeCoralDeep: '#8F3F0E',
      homeSand: '#5E6B00', homeSandInk: '#4F5A00', homeTeal: '#0B5E85', homeTealSoft: '#0B6E99',
      homeWarmSurface: '#F3F8D2', homeWarmLine: '#C8DC32', homeHeroText: '#FFFFFF', homeHeroMuted: '#E3F4FC',
      homeHeroSubtitle: '#FFFFFF', homeCollectText: '#FFFFFF', homeShadow: '#161616',
      // "Find a pin" card
      homeHeroFill: '#EE7F3B', homeHeroFillEnd: '#E26A22', homeHeroOn: '#161616',
    }),
    dark: themed(colors.dark as Palette, {
      homeBackground: '#111111', homeSurface: '#1D1B19', homeInk: '#FFF6EE', homeMuted: '#D3B49A',
      homeLine: '#33302C', homeAqua: '#3A2414', homeCoral: '#F08A47', homeCoralDeep: '#F7AE7E',
      homeSand: '#D4E65A', homeSandInk: '#D4E65A', homeTeal: '#0B4F70', homeTealSoft: '#6FCBF0',
      homeWarmSurface: '#262B0A', homeWarmLine: '#8FA21C', homeHeroText: '#FFFFFF', homeHeroMuted: '#E3F4FC',
      homeHeroSubtitle: '#FFF6EE', homeCollectText: '#FFF6EE', homeShadow: '#000000',
    }),
  },

  // The "Find a pin" card is the soft pink with dark plum labels; buttons use
  // a deeper pink that white labels read on.
  blossomBow: {
    id: 'blossomBow',
    label: 'Blossom Bow',
    description: 'White with a soft pink bow, lavender and a golden-orange trim.',
    light: themed(colors.light, {
      homeBackground: '#FFFBFD', homeSurface: '#FFFFFF', homeInk: '#2A1F3D', homeMuted: '#5E5672',
      homeLine: '#F2E4EE', homeAqua: '#EEE8FB', homeCoral: '#C7457A', homeCoralDeep: '#9E2F5E',
      homeSand: '#8A4B00', homeSandInk: '#8A4B00', homeTeal: '#5B4AA8', homeTealSoft: '#7262C2',
      homeWarmSurface: '#FFF1DC', homeWarmLine: '#F5A623', homeHeroText: '#FFFFFF', homeHeroMuted: '#EEE8FB',
      homeHeroSubtitle: '#FFFFFF', homeCollectText: '#FFFFFF', homeShadow: '#2A1F3D',
      // "Find a pin" card
      homeHeroFill: '#F4A7C6', homeHeroFillEnd: '#EE93B8', homeHeroOn: '#2A1F3D',
    }),
    dark: themed(colors.dark as Palette, {
      homeBackground: '#1A1628', homeSurface: '#241E36', homeInk: '#FFF5FA', homeMuted: '#C2B8D8',
      homeLine: '#3A3156', homeAqua: '#3A3160', homeCoral: '#F4A7C6', homeCoralDeep: '#F8C4D9',
      homeSand: '#F7B23B', homeSandInk: '#F7B23B', homeTeal: '#3E3370', homeTealSoft: '#B9ABEA',
      homeWarmSurface: '#33240F', homeWarmLine: '#6B4A17', homeHeroText: '#FFFFFF', homeHeroMuted: '#E6DEFA',
      homeHeroSubtitle: '#FFF5FA', homeCollectText: '#FFF5FA', homeShadow: '#000000',
    }),
  },

};

export const COLOUR_THEME_IDS = Object.keys(COLOUR_THEMES) as PaletteId[];

export function isPaletteId(v: unknown): v is PaletteId {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(COLOUR_THEMES, v);
}

/**
 * Semantic names for the Storybook palette (UX-038a, #150). Each one is the
 * same value as an existing `home*` token, in light and dark, so nothing
 * changes on screen. New code should use these: the `home*` names describe
 * the retired Sea Glass & Coral palette (`homeCoral` is periwinkle,
 * `homeSand` is plum, `homeAqua` is a lavender surface) and stay only so old
 * call sites keep working. Available as `useColors().tokens`.
 */
export function semanticColors(p: Palette) {
  return {
    bg: {
      /** Warm ivory page background. */
      canvas: p.homeBackground,
      /** Cards and sheets. */
      surface: p.homeSurface,
      /** Lavender-tinted subtle fill: chips, image wells, tracks. */
      subtle: p.homeAqua,
      /** Plum-tinted surface for treasure moments. */
      treasure: p.homeWarmSurface,
    },
    text: {
      primary: p.homeInk,
      muted: p.homeMuted,
      /** Text on the hero gradient and other dark fills. */
      onHero: p.homeHeroText,
      onHeroMuted: p.homeHeroMuted,
    },
    line: {
      default: p.homeLine,
      treasure: p.homeWarmLine,
    },
    action: {
      /** Periwinkle: primary buttons, links, selection. */
      primary: p.homeCoral,
      /** Deeper periwinkle for text-style actions and icons on light fills. */
      primaryDeep: p.homeCoralDeep,
    },
    accent: {
      /** Plum, reserved for treasure moments (LE badges, set completion, official callouts). */
      treasure: p.homeSand,
      treasureInk: p.homeSandInk,
      /** Deep teal fill (Continue Collecting card). */
      teal: p.homeTeal,
      tealSoft: p.homeTealSoft,
    },
    status: {
      owned: p.owned,
      wanted: p.wanted,
      forTrade: p.forTrade,
    },
    danger: p.destructive,
    shadow: p.homeShadow,
  } as const;
}

export type SemanticColors = ReturnType<typeof semanticColors>;

export default colors;
