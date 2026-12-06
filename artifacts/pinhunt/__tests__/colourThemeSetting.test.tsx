import React from 'react';
import { Appearance } from 'react-native';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import colors, { COLOUR_THEME_IDS, COLOUR_THEMES, DEFAULT_PALETTE_ID } from '../constants/colors';
import { useColors } from '../hooks/useColors';
import { APPEARANCE_STORAGE_KEY, __resetAppearanceForTests, setAppearance } from '../hooks/useAppearance';
import {
  COLOUR_THEME_STORAGE_KEY,
  __resetColourThemeForTests,
  loadColourTheme,
  setColourTheme,
} from '../hooks/useColourTheme';
import AppearanceScreen from '../app/settings/appearance';

jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => 'light' }));
jest.mock('expo-router', () => ({ Stack: { Screen: () => null } }));
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn() }));
jest.spyOn(Appearance, 'setColorScheme').mockImplementation(() => {});

beforeEach(async () => {
  __resetAppearanceForTests();
  __resetColourThemeForTests();
  await AsyncStorage.multiRemove([APPEARANCE_STORAGE_KEY, COLOUR_THEME_STORAGE_KEY]);
});

describe('Colour theme picker', () => {
  it('offers Storybook first, as the default, plus eight alternatives', () => {
    expect(DEFAULT_PALETTE_ID).toBe('storybook');
    expect(COLOUR_THEME_IDS).toEqual([
      'storybook', 'castleDusk', 'noirGold', 'neonArcade',
      'classicShorts', 'rosyBowDots', 'sailorBlue', 'turtleneckOrange', 'blossomBow',
    ]);
    // Storybook is the existing palette, unchanged.
    expect(COLOUR_THEMES.storybook.light).toBe(colors.light);
    expect(COLOUR_THEMES.storybook.dark).toBe(colors.dark);
  });

  it('the "Find a pin" card uses the primary pair, plain, unless a theme sets its own', () => {
    // [theme, scheme] → the hero tokens that theme sets for itself.
    const own: Record<string, string[]> = {
      'rosyBowDots light': ['homeHeroDots'],
      'rosyBowDots dark': ['homeHeroFill', 'homeHeroFillEnd', 'homeHeroOn', 'homeHeroDots'],
      'sailorBlue light': ['homeHeroStripe'],
      'sailorBlue dark': ['homeHeroStripe'],
      'turtleneckOrange light': ['homeHeroFill', 'homeHeroFillEnd', 'homeHeroOn'],
      'blossomBow light': ['homeHeroFill', 'homeHeroFillEnd', 'homeHeroOn'],
    };
    for (const id of COLOUR_THEME_IDS) {
      for (const scheme of ['light', 'dark'] as const) {
        const p = COLOUR_THEMES[id][scheme];
        const set = own[`${id} ${scheme}`] ?? [];
        const defaults: Record<string, string> = {
          homeHeroFill: p.homeCoral, homeHeroFillEnd: p.homeCoralDeep, homeHeroOn: p.homeSurface,
          homeHeroStripe: '', homeHeroDots: '',
        };
        for (const [token, value] of Object.entries(defaults)) {
          const actual = p[token as keyof typeof p];
          if (set.includes(token)) expect([id, scheme, token, actual]).not.toEqual([id, scheme, token, value]);
          else expect([id, scheme, token, actual]).toEqual([id, scheme, token, value]);
        }
      }
    }
  });

  it('themes only change collector (home*) tokens; status and legacy colours stay the same', () => {
    for (const id of COLOUR_THEME_IDS) {
      for (const scheme of ['light', 'dark'] as const) {
        const p = COLOUR_THEMES[id][scheme];
        const base = scheme === 'light' ? colors.light : colors.dark;
        for (const key of Object.keys(base) as (keyof typeof base)[]) {
          if (!key.startsWith('home')) expect([id, scheme, key, p[key]]).toEqual([id, scheme, key, base[key]]);
        }
      }
    }
  });

  it('useColors follows the chosen theme in light and dark, at once', async () => {
    const { result } = await renderHook(() => useColors());
    expect(result.current.homeCoral).toBe(colors.light.homeCoral);
    await act(async () => setColourTheme('noirGold'));
    expect(result.current.homeCoral).toBe(COLOUR_THEMES.noirGold.light.homeCoral);
    expect(result.current.tokens.action.primary).toBe(COLOUR_THEMES.noirGold.light.homeCoral);
    await act(async () => setAppearance('dark'));
    expect(result.current.homeBackground).toBe(COLOUR_THEMES.noirGold.dark.homeBackground);
  }, 20_000);

  it('saves the theme on the device and restores it', async () => {
    setColourTheme('neonArcade');
    expect(await AsyncStorage.getItem(COLOUR_THEME_STORAGE_KEY)).toBe('neonArcade');
    __resetColourThemeForTests();
    await loadColourTheme();
    const { result } = await renderHook(() => useColors());
    expect(result.current.homeCoral).toBe(COLOUR_THEMES.neonArcade.light.homeCoral);
  });

  it('falls back to Storybook for an unknown saved theme (e.g. one later removed)', async () => {
    await AsyncStorage.setItem(COLOUR_THEME_STORAGE_KEY, 'retiredTheme');
    await loadColourTheme();
    const { result } = await renderHook(() => useColors());
    expect(result.current.homeCoral).toBe(colors.light.homeCoral);
  });

  it('Appearance screen lists the themes and picking one applies and saves it', async () => {
    await render(<AppearanceScreen />);
    expect(screen.getByRole('header', { name: 'Colour theme' })).toBeTruthy();
    for (const id of COLOUR_THEME_IDS) {
      expect(screen.getByRole('radio', { name: new RegExp(`^${COLOUR_THEMES[id].label.replace('&', '\\&')}\\.`) })).toBeTruthy();
    }
    expect(screen.getByRole('radio', { name: /^Storybook\./ }).props.accessibilityState).toEqual({ checked: true });
    await fireEvent.press(screen.getByRole('radio', { name: /^Castle Dusk\./ }));
    expect(screen.getByRole('radio', { name: /^Castle Dusk\./ }).props.accessibilityState).toEqual({ checked: true });
    expect(screen.getByRole('radio', { name: /^Storybook\./ }).props.accessibilityState).toEqual({ checked: false });
    expect(await AsyncStorage.getItem(COLOUR_THEME_STORAGE_KEY)).toBe('castleDusk');
  });
});
