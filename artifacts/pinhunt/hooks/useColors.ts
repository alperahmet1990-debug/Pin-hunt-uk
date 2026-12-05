import { useResolvedColorScheme } from './useAppearance';
import { useColourTheme } from './useColourTheme';
import colors, { COLOUR_THEMES, semanticColors } from '@/constants/colors';

/**
 * Returns the design tokens for the current color scheme and colour theme.
 *
 * The returned object contains all color tokens for the active palette
 * plus scheme-independent values like `radius`.
 *
 * The palette is the collector's colour theme (Storybook by default, see
 * `COLOUR_THEMES` in constants/colors.ts and hooks/useColourTheme.ts) in the
 * light or dark scheme: the device's appearance setting, or the in-app
 * Appearance choice (System · Light Side · Dark Side, #224) when one is set.
 */
export function useColors() {
  const scheme = useResolvedColorScheme();
  const theme = COLOUR_THEMES[useColourTheme()] ?? COLOUR_THEMES.storybook;
  const palette = scheme === 'dark' ? theme.dark : theme.light;
  // `tokens`: semantic names for the same values (constants/colors.ts, #150).
  return { ...palette, radius: colors.radius, tokens: semanticColors(palette) };
}
