/**
 * #1164 (launch legal review, B7): an address reminder at the top of every
 * chat, and a note on Messages when the collector's own messages are off
 * (the default for new accounts from migration 127), with a way to turn
 * them on.
 */
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react-native';

const mockPush = jest.fn();
let mockProfile: { allowMessages: boolean } | null = null;
let mockParams: Record<string, string> = { id: 'c1' };
const mockGetConversations = jest.fn();
const mockRepo = {
  getConversations: (...a: unknown[]) => mockGetConversations(...a),
  getContactPreferences: () => Promise.resolve({ acceptsMessages: true, acceptsTradeRequests: true }),
  getConversation: () => Promise.resolve({
    id: 'c1', participantAId: 'u1', participantBId: 'u2', createdAt: '2026-10-13T10:00:00Z',
    otherParticipant: { id: 'u2', username: 'bea' },
  }),
  getConversationMessages: () => Promise.resolve([{
    id: 'm1', conversationId: 'c1', senderId: 'u2', body: 'Hello there', messageType: 'text',
    pinIds: [], forTradePinIds: [], photoUrls: [], createdAt: '2026-10-13T10:00:00Z',
  }]),
  getCommunityPost: () => Promise.resolve(null),
  getPotentialTrades: () => Promise.resolve([]),
  sendConversationMessage: jest.fn(),
};

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => {
  const R = require('react');
  return {
    useRouter: () => ({ push: mockPush, back: jest.fn() }),
    useLocalSearchParams: () => mockParams,
    // Once on mount: enough for Messages to load, and the chat's callback
    // changes identity on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useFocusEffect: (cb: () => void) => { R.useEffect(() => { cb(); }, []); },
    Stack: { Screen: () => null },
  };
});
jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn() }));
jest.mock('@/hooks/useCommunity', () => ({ useCommunity: () => ({ repo: mockRepo, userId: 'u1' }) }));
jest.mock('@/context/BlockedUsersContext', () => ({ useBlockedUsers: () => ({ blockedIds: new Set<string>(), isBlocked: () => false }) }));
jest.mock('@/context/UnreadMessagesContext', () => ({
  useUnreadMessages: () => ({ unreadByConversation: {}, markRead: jest.fn() }),
}));
jest.mock('@/context/ProfileContext', () => ({ useProfile: () => ({ profile: mockProfile }) }));
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ collection: {} }) }));
jest.mock('@/context/PinCatalogueContext', () => ({
  usePinCatalogue: () => ({ pins: [], ensurePins: () => Promise.resolve() }),
}));

beforeEach(() => {
  mockPush.mockClear();
  mockGetConversations.mockReset().mockResolvedValue([]);
});
afterEach(cleanup);

describe('Messages: your messages are off (#1164)', () => {
  const Screen = () => {
    const C = require('../app/community/conversations').default;
    return <C />;
  };

  it('says so, and "Turn on messages" opens Edit Profile at the setting', async () => {
    mockProfile = { allowMessages: false };
    await render(<Screen />);
    expect(await screen.findByText('Your messages are off')).toBeTruthy();
    expect(screen.getByText("Other collectors can't start a chat with you. Your chats and trades carry on.")).toBeTruthy();
    await fireEvent.press(screen.getByTestId('messages-off-note'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/edit-profile', params: { section: 'messages' } });
  });

  it.each([
    ['messages are on', { allowMessages: true }],
    ['the profile has not loaded', null],
  ])('shows nothing when %s', async (_label, profile) => {
    mockProfile = profile;
    await render(<Screen />);
    expect(await screen.findByText(/Start a conversation/)).toBeTruthy();
    expect(screen.queryByTestId('messages-off-note')).toBeNull();
  });
});

describe('Starting a chat with your messages off (#1164)', () => {
  const Screen = () => {
    const C = require('../app/community/start-conversation').default;
    return <C />;
  };
  afterEach(() => { mockParams = { id: 'c1' }; });

  it('says so the first time a new collector messages someone, with the way to turn them on', async () => {
    mockProfile = { allowMessages: false };
    mockParams = { recipientId: 'u2', recipientName: 'bea' };
    await render(<Screen />);
    expect(await screen.findByText('Your messages are off')).toBeTruthy();
    expect(screen.getByText("They can reply in this chat. Other collectors can't start one with you until you turn messages on.")).toBeTruthy();
    await fireEvent.press(screen.getByTestId('messages-off-note'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/edit-profile', params: { section: 'messages' } });
  });

  it('shows nothing when messages are on', async () => {
    mockProfile = { allowMessages: true };
    mockParams = { recipientId: 'u2', recipientName: 'bea' };
    await render(<Screen />);
    expect(await screen.findByText('@bea')).toBeTruthy();
    expect(screen.queryByTestId('messages-off-note')).toBeNull();
  });
});

describe('Chat: address reminder (#1164)', () => {
  it('sits at the top of the conversation', async () => {
    mockProfile = { allowMessages: true };
    const ChatScreen = require('../app/community/chat/[id]').default;
    const view = await render(<ChatScreen />);
    expect(await screen.findByText('Hello there')).toBeTruthy();
    expect(screen.getByText("Only share your address with a trade partner, once you've agreed a trade.")).toBeTruthy();
    view.unmount();
  });
});
