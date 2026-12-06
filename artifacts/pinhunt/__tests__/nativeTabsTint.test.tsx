/**
 * #893: on iOS (Liquid Glass) the selected tab takes the colour theme's
 * accent, in every theme, light and dark, and follows a theme change at once.
 */
import React from 'react';
import { act, render } from '@testing-library/react-native';
import { COLOUR_THEMES, COLOUR_THEME_IDS } from '../constants/colors';
import { setColourTheme } from '../hooks/useColourTheme';
import { setAppearance } from '../hooks/useAppearance';

const mockTabsProps: Array<Record<string, unknown>> = [];

jest.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => true }));
jest.mock('expo-router/unstable-native-tabs', () => {
  // Only the props matter here: render nothing below the tab bar.
  const NativeTabs = (props: Record<string, unknown>) => {
    mockTabsProps.push(props);
    return null;
  };
  const Part = () => null;
  const Trigger = Object.assign(Part, { Icon: Part, Label: Part, Badge: Part });
  return { NativeTabs: Object.assign(NativeTabs, { Trigger }) };
});
jest.mock('expo-router', () => ({ Tabs: Object.assign(() => null, { Screen: () => null }) }));
jest.mock('@/context/UnreadMessagesContext', () => ({ useUnreadMessages: () => ({ totalUnread: 0 }) }));
jest.mock('@/context/SubmissionNotificationsContext', () => ({ useSubmissionNotifications: () => ({ unseenCount: 0 }) }));

import TabLayout from '../app/(tabs)/_layout';

const lastTint = () => mockTabsProps[mockTabsProps.length - 1]?.tintColor;

afterEach(async () => {
  await act(async () => { setColourTheme('storybook'); setAppearance('light'); });
});

describe('iOS native tab bar tint (#893)', () => {
  it.each(COLOUR_THEME_IDS.flatMap(id => (['light', 'dark'] as const).map(scheme => [id, scheme] as const)))(
    '%s, %s: the selected tab uses the theme accent',
    async (id, scheme) => {
      await act(async () => { setColourTheme(id); setAppearance(scheme); });
      await render(<TabLayout />);
      expect(lastTint()).toBe(COLOUR_THEMES[id][scheme].homeCoral);
    },
  );

  it('follows a theme change without a restart', async () => {
    await act(async () => { setAppearance('light'); });
    await render(<TabLayout />);
    expect(lastTint()).toBe(COLOUR_THEMES.storybook.light.homeCoral);
    await act(async () => { setColourTheme('noirGold'); setAppearance('dark'); });
    expect(lastTint()).toBe(COLOUR_THEMES.noirGold.dark.homeCoral);
  });
});
