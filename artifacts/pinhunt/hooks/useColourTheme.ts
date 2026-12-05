/**
 * Colour theme preference (Settings › Appearance › Colour theme).
 *
 * Which palette the app is drawn in: Storybook (the default) or one of the
 * optional themes in constants/colors.ts `COLOUR_THEMES`. It sits beside the
 * light/dark choice (hooks/useAppearance.ts) and works the same way: a
 * per-device UI preference in AsyncStorage (no account data), applied at once
 * through useColors(). An unknown saved value (e.g. a theme that was later
 * removed) falls back to the default.
 */
import { useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DEFAULT_PALETTE_ID, isPaletteId, type PaletteId } from '@/constants/colors';

export const COLOUR_THEME_STORAGE_KEY = '@pinhunt_colour_theme_v1';

let current: PaletteId = DEFAULT_PALETTE_ID;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

/** Read the saved theme once; anything unexpected keeps the default. */
export function loadColourTheme(): Promise<void> {
  if (!loading) {
    loading = AsyncStorage.getItem(COLOUR_THEME_STORAGE_KEY)
      .then(saved => {
        if (isPaletteId(saved) && saved !== current) {
          current = saved;
          emit();
        }
      })
      .catch(() => {});
  }
  return loading;
}

export function getColourTheme(): PaletteId {
  return current;
}

export function setColourTheme(id: PaletteId) {
  if (!isPaletteId(id)) return;
  current = id;
  emit();
  AsyncStorage.setItem(COLOUR_THEME_STORAGE_KEY, id).catch(() => {});
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  void loadColourTheme();
  return () => { listeners.delete(listener); };
}

/** The chosen colour theme id. */
export function useColourTheme(): PaletteId {
  return useSyncExternalStore(subscribe, getColourTheme, getColourTheme);
}

/** Test helper: forget the in-memory state. */
export function __resetColourThemeForTests() {
  current = DEFAULT_PALETTE_ID;
  loading = null;
  listeners.clear();
}
