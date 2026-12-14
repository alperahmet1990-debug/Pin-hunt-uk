/**
 * #1158: messages from a deleted account. The sender is gone (no senderId)
 * and, 90 days on, the purge (migration 128) has replaced the text with
 * "Message deleted". The chat still opens and shows it on the other
 * collector's side, with no name.
 */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import type { ConversationMessage } from '@workspace/pin-repository';

const msg = (id: string, senderId: string | undefined, body: string, s: number): ConversationMessage => ({
  id, conversationId: 'c1', senderId: senderId as string, body,
  messageType: 'text', pinIds: [], forTradePinIds: [], photoUrls: [],
  createdAt: new Date(Date.UTC(2026, 11, 1, 10, 0, s)).toISOString(),
});
const mockMessages: ConversationMessage[] = [
  msg('m1', undefined, 'Message deleted', 1),
  msg('m2', 'u1', 'Thanks, got the pin', 2),
  msg('m3', undefined, 'Still here for now', 3),
];
const mockRepo = {
  getContactPreferences: () => Promise.resolve({ acceptsMessages: true, acceptsTradeRequests: true }),
  // The deleted collector's side of the conversation is empty.
  getConversation: () => Promise.resolve({
    id: 'c1', participantAId: 'u1', participantBId: null, createdAt: '2026-11-01T10:00:00Z',
  }),
  getConversationMessages: () => Promise.resolve(mockMessages),
  getCommunityPost: () => Promise.resolve(null),
  getPotentialTrades: () => Promise.resolve([]),
};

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
jest.mock('@/context/PinCatalogueContext', () => ({ usePinCatalogue: () => ({ pins: [], ensurePins: () => Promise.resolve() }) }));

describe('Chat with a deleted account (#1158)', () => {
  it('opens and shows a cleared message as "Message deleted"', async () => {
    const ChatScreen = require('../app/community/chat/[id]').default;
    await render(<ChatScreen />);
    expect(await screen.findByText('Message deleted')).toBeTruthy();
    expect(screen.getByText('Thanks, got the pin')).toBeTruthy();
    // Within the 90 days the text is still there, just without a sender.
    expect(screen.getByText('Still here for now')).toBeTruthy();
  });
});
