/**
 * #35: the screens ask about notifications only after a message is sent or a
 * trade proposed, never on opening and never when the send fails.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

const mockAsk = jest.fn();
const mockSend = jest.fn();
const mockPropose = jest.fn();
const mockStart = jest.fn();
let mockParams: Record<string, string> = {};
const at = (m: number) => `2026-11-09T10:0${m}:00Z`;
const msg = (id: string, senderId: string, pinIds: string[]) => ({
  id, conversationId: 'c1', senderId, body: '', messageType: 'pin_share', pinIds,
  forTradePinIds: [], photoUrls: [], createdAt: at(1),
});
const mockRepo = {
  getContactPreferences: () => Promise.resolve({ acceptsMessages: true, acceptsTradeRequests: true }),
  getConversation: () => Promise.resolve({
    id: 'c1', participantAId: 'u1', participantBId: 'u2', createdAt: at(0),
    otherParticipant: { id: 'u2', username: 'bea' },
  }),
  getConversationMessages: () => Promise.resolve([msg('m1', 'u1', ['PHUK-1']), msg('m2', 'u2', ['PHUK-2'])]),
  getCommunityPost: () => Promise.resolve(null),
  getPotentialTrades: () => Promise.resolve([]),
  getConversationIdForTrade: () => Promise.resolve('c1'),
  sendConversationMessage: (...a: unknown[]) => mockSend(...a),
  proposeTradeInChat: (...a: unknown[]) => mockPropose(...a),
  startConversation: (...a: unknown[]) => mockStart(...a),
};
const mockPins = [
  { id: 'PHUK-1', title: 'Mickey Classic', collection: 'Park Icons', characters: [], brand: 'Disneyland Paris' },
  { id: 'PHUK-2', title: 'Dumbo Blue Sky', collection: 'Park Icons', characters: [], brand: 'Disneyland Paris' },
];

jest.mock('@/hooks/usePushPrompt', () => ({ usePushPrompt: () => mockAsk }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaView: require('react-native').View,
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => mockParams,
  useFocusEffect: () => {},
  Stack: { Screen: () => null },
}));
jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn(), MediaTypeOptions: {} }));
jest.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: false,
  supabase: { channel: () => ({ on() { return this; }, subscribe() { return this; } }), removeChannel: jest.fn() },
}));
jest.mock('@/components/Avatar', () => ({ Avatar: () => null }));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, session: null }) }));
jest.mock('@/context/UnreadMessagesContext', () => ({ useUnreadMessages: () => ({ totalUnread: 0, markRead: jest.fn(), refresh: jest.fn() }) }));
jest.mock('@/hooks/useCommunity', () => ({ useCommunity: () => ({ repo: mockRepo, userId: 'u1' }) }));
jest.mock('@/hooks/useMarketplace', () => ({ useMarketplace: () => ({ repo: mockRepo, userId: 'u1' }) }));
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ collection: {} }) }));
jest.mock('@/context/PinCatalogueContext', () => ({ usePinCatalogue: () => ({ pins: mockPins, ensurePins: () => Promise.resolve() }) }));
jest.mock('@/context/ProfileContext', () => ({ useProfile: () => ({ profile: null }) }));

const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)); }); };

beforeEach(() => {
  jest.clearAllMocks();
  mockSend.mockImplementation((_c: string, _u: string, body: string) => Promise.resolve({ ...msg('new', 'u1', []), messageType: 'text', body }));
  mockPropose.mockResolvedValue({ id: 't9', status: 'pending' });
  mockStart.mockResolvedValue({ id: 'c2' });
});

describe('Chat asks about notifications only after it worked (#35)', () => {
  beforeEach(() => { mockParams = { id: 'c1' }; });
  const ChatScreen = () => { const S = require('../app/community/chat/[id]').default; return <S />; };

  it('opening a chat never asks', async () => {
    await render(<ChatScreen />);
    await settle();
    expect(mockAsk).not.toHaveBeenCalled();
  });

  it('asks after a message is sent, not when the send fails', async () => {
    await render(<ChatScreen />);
    await settle();
    mockSend.mockRejectedValueOnce(new Error('offline'));
    await fireEvent.changeText(screen.getByPlaceholderText('Type a message…'), 'hello');
    await fireEvent.press(screen.getByLabelText('Send'));
    await settle();
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockAsk).not.toHaveBeenCalled();

    await fireEvent.changeText(screen.getByPlaceholderText('Type a message…'), 'hello again');
    await fireEvent.press(screen.getByLabelText('Send'));
    await settle();
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockAsk).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('asks after a trade is proposed, not when the proposal fails', async () => {
    await render(<ChatScreen />);
    await settle();
    const propose = async () => {
      await fireEvent.press(screen.getAllByRole('button', { name: 'Propose Trade' })[0]);
      const buttons = screen.getAllByRole('button', { name: 'Propose Trade' });
      await fireEvent.press(buttons[buttons.length - 1]);
      await settle();
    };
    mockPropose.mockRejectedValueOnce(new Error('offline'));
    await propose();
    expect(mockPropose).toHaveBeenCalledTimes(1);
    expect(mockAsk).not.toHaveBeenCalled();

    await propose();
    expect(mockPropose).toHaveBeenCalledTimes(2);
    expect(mockAsk).toHaveBeenCalledTimes(1);
  }, 30_000);
});

describe('Starting a conversation asks only after it worked (#35)', () => {
  beforeEach(() => { mockParams = { recipientId: 'them', recipientName: 'pinpal' }; });
  const Start = () => { const S = require('../app/community/start-conversation').default; return <S />; };

  it('never on opening; not when starting fails; once it has started', async () => {
    await render(<Start />);
    await settle();
    expect(mockAsk).not.toHaveBeenCalled();

    mockStart.mockRejectedValueOnce(new Error('offline'));
    await fireEvent.changeText(screen.getByPlaceholderText('Hi! I saw your post and…'), 'Hello');
    await fireEvent.press(screen.getByText('Send Message'));
    await settle();
    expect(mockStart).toHaveBeenCalledTimes(1);
    expect(mockAsk).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByText('Send Message'));
    await settle();
    expect(mockStart).toHaveBeenCalledTimes(2);
    expect(mockAsk).toHaveBeenCalledTimes(1);
  });
});
