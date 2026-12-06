/**
 * #953: a pin shared in a chat shows its title, FOR TRADE tag and price chip.
 * A bubble only had maxWidth, so it sized to its content and the card's
 * flex text column collapsed to nothing. Pin-share bubbles now get a fixed
 * width equal to that cap; text bubbles still size to their content.
 * (Layout itself isn't computed in jest: this checks the styles and content.)
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import type { ConversationMessage } from '@workspace/pin-repository';

const base = { conversationId: 'c1', body: '', forTradePinIds: [] as string[], photoUrls: [] as string[], pinIds: [] as string[] };
const mockMessages: ConversationMessage[] = [
  { ...base, id: 'm1', senderId: 'u2', messageType: 'pin_share', pinIds: ['p1', 'p2'], forTradePinIds: ['p2'], createdAt: '2026-12-06T10:00:00Z' },
  { ...base, id: 'm2', senderId: 'u2', messageType: 'text', body: 'Any of these on your ISO?', createdAt: '2026-12-06T10:00:30Z' },
  { ...base, id: 'm3', senderId: 'u1', messageType: 'pin_share', pinIds: ['p3'], createdAt: '2026-12-06T10:02:00Z' },
];
const mockRepo = {
  getContactPreferences: () => Promise.resolve({ acceptsMessages: true, acceptsTradeRequests: true }),
  getConversation: () => Promise.resolve({
    id: 'c1', participantAId: 'u1', participantBId: 'u2', createdAt: '2026-12-06T09:00:00Z',
    otherParticipant: { id: 'u2', username: 'bea' },
  }),
  getConversationMessages: () => Promise.resolve(mockMessages),
  getPotentialTrades: () => Promise.resolve([]),
};
const pin = (id: string, title: string) => ({ id, title, brand: 'Disney Parks', collection: 'Classics', characters: [], tags: [], imageUrl: null });
const mockPins = new Map([
  ['p1', pin('p1', 'Mickey Classic Silhouette')],
  ['p2', pin('p2', 'Castle Fireworks Night')],
  ['p3', pin('p3', 'Minnie Bow')],
]);

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ id: 'c1' }),
  useFocusEffect: () => {},
  Stack: { Screen: () => null },
}));
jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn() }));
jest.mock('@/hooks/useCommunity', () => ({ useCommunity: () => ({ repo: mockRepo, userId: 'u1' }) }));
jest.mock('@/context/UnreadMessagesContext', () => ({ useUnreadMessages: () => ({ markRead: jest.fn() }) }));
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ collection: {} }) }));
jest.mock('@/context/PinCatalogueContext', () => ({
  usePinCatalogue: () => ({ pins: [...mockPins.values()], pinMap: mockPins, getPin: (id: string) => mockPins.get(id), ensurePins: () => Promise.resolve() }),
}));
// The chip loads its own price; here it just shows which pin it was given.
jest.mock('@/components/UkAskingChip', () => {
  const { Text } = require('react-native');
  return { UkAskingChip: ({ pinhuntId }: { pinhuntId: string }) => <Text>{`price chip ${pinhuntId}`}</Text> };
});

/** The nearest ancestor with a bubble's padding and border radius. */
function bubbleOf(node: { parent: unknown; props: { style?: unknown } } | null) {
  let n = node;
  while (n) {
    const s = StyleSheet.flatten(n.props.style as never) as Record<string, unknown> | undefined;
    if (s && s.maxWidth === '78%') return s;
    n = n.parent as typeof n;
  }
  return null;
}

describe('Chat: shared pin cards (#953)', () => {
  it('shows each shared pin\'s title, FOR TRADE tag and asking-price chip', async () => {
    const ChatScreen = require('../app/community/chat/[id]').default;
    await render(<ChatScreen />);
    expect(await screen.findByText('Mickey Classic Silhouette')).toBeTruthy();
    expect(screen.getByText('Castle Fireworks Night')).toBeTruthy();
    expect(screen.getByText('Minnie Bow')).toBeTruthy();
    expect(screen.getAllByText('FOR TRADE')).toHaveLength(1);
    for (const id of ['p1', 'p2', 'p3']) expect(screen.getByText(`price chip ${id}`)).toBeTruthy();
  });

  it('gives pin-share bubbles a fixed width at the cap, from either side; text bubbles stay content-sized', async () => {
    const ChatScreen = require('../app/community/chat/[id]').default;
    await render(<ChatScreen />);
    const theirs = bubbleOf(await screen.findByText('Mickey Classic Silhouette') as never);
    const mine = bubbleOf(screen.getByText('Minnie Bow') as never);
    const text = bubbleOf(screen.getByText('Any of these on your ISO?') as never);
    expect(theirs).toMatchObject({ width: '78%', maxWidth: '78%' });
    expect(mine).toMatchObject({ width: '78%', maxWidth: '78%' });
    expect(text).not.toBeNull();
    expect(text).not.toHaveProperty('width');
  });
});
