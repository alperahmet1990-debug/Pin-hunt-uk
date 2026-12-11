// Community tab: the Posts | Walls switch (migration 125). `?view=walls`
// opens straight on Walls, and the header '+' adds to your wall there instead
// of starting a post.
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

let mockParams: Record<string, string> = {};
const mockPush = jest.fn();
const mockPost = {
  id: 'post1', authorId: 'u2', postType: 'general', body: 'Look at my new lanyard', photos: [],
  authorProfile: { id: 'u2', username: 'bea', displayName: 'Bea' }, commentCount: 0,
  createdAt: '2026-12-10T10:00:00Z', updatedAt: '2026-12-10T10:00:00Z',
};
const mockRepo = {
  getCommunityFeed: () => Promise.resolve([mockPost]),
  getCommunityPost: () => Promise.resolve(null),
  getPinsByIds: () => Promise.resolve([]),
};

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaView: require('react-native').View,
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ setParams: jest.fn(), push: mockPush, back: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => mockParams,
  useFocusEffect: () => {},
  Stack: { Screen: () => null },
}));
jest.mock('expo-haptics', () => ({ impactAsync: jest.fn(), selectionAsync: jest.fn(), notificationAsync: jest.fn(), ImpactFeedbackStyle: {}, NotificationFeedbackType: {} }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: require('react-native').View }));
jest.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: false,
  supabase: { channel: () => ({ on() { return this; }, subscribe() { return this; } }), removeChannel: jest.fn() },
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, session: null, signOut: jest.fn() }) }));
jest.mock('@/context/ProfileContext', () => ({ useProfile: () => ({ profile: { id: 'u1', username: 'demo', isAdmin: false }, loading: false }) }));
jest.mock('@/context/UnreadMessagesContext', () => ({ useUnreadMessages: () => ({ totalUnread: 0 }) }));
jest.mock('@/hooks/useCommunity', () => ({ useCommunity: () => ({ repo: mockRepo, userId: 'u1' }) }));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: false, loading: false }) }));
jest.mock('@/context/PinCatalogueContext', () => ({
  usePinCatalogue: () => ({ pins: [], repository: mockRepo, ensurePins: () => Promise.resolve(), loading: false }),
}));
jest.mock('@/components/WallsFeed', () => ({
  WallsFeed: () => require('react').createElement(require('react-native').Text, null, 'WALLS FEED'),
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const CommunityScreen = require('../app/(tabs)/community').default as React.ComponentType;

beforeEach(() => {
  mockParams = {};
  mockPush.mockClear();
});

it('opens on Posts, and + starts a new post', async () => {
  await render(<CommunityScreen />);
  expect(screen.getByRole('tab', { name: /Posts/ }).props.accessibilityState).toMatchObject({ selected: true });
  expect(await screen.findByText('Look at my new lanyard')).toBeTruthy();
  expect(screen.queryByText('WALLS FEED')).toBeNull();

  await fireEvent.press(screen.getByRole('button', { name: 'New post' }));
  expect(mockPush).toHaveBeenCalledWith('/community/create-post');
});

it('switching to Walls shows the Walls feed, and + adds to your wall', async () => {
  await render(<CommunityScreen />);
  await fireEvent.press(screen.getByRole('tab', { name: /Walls/ }));

  expect(screen.getByRole('tab', { name: /Walls/ }).props.accessibilityState).toMatchObject({ selected: true });
  expect(screen.getByText('WALLS FEED')).toBeTruthy();
  expect(screen.queryByText('Look at my new lanyard')).toBeNull();
  expect(screen.queryByRole('button', { name: 'New post' })).toBeNull();

  await fireEvent.press(screen.getByRole('button', { name: 'Add to your wall' }));
  expect(mockPush).toHaveBeenCalledWith('/wall/new');
  expect(mockPush).not.toHaveBeenCalledWith('/community/create-post');
});

it('?view=walls opens straight on Walls', async () => {
  mockParams = { view: 'walls' };
  await render(<CommunityScreen />);
  expect(screen.getByRole('tab', { name: /Walls/ }).props.accessibilityState).toMatchObject({ selected: true });
  expect(screen.getByText('WALLS FEED')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Add to your wall' })).toBeTruthy();
});
