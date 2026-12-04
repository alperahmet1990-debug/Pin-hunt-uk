/**
 * UXR-30 (#696): a failed background poll keeps the conversation and the typed
 * text on screen (with a stale line); sharing pins keeps the typed text.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

const msg = (id: string, body: string) => ({
  id, conversationId: 'c1', senderId: 'u2', body, messageType: 'text' as const,
  pinIds: [], forTradePinIds: [], photoUrls: [], createdAt: '2026-10-13T10:00:00Z',
});
const mockGetMessages = jest.fn();
const mockSend = jest.fn();
const mockRepo = {
  getContactPreferences: () => Promise.resolve({ acceptsMessages: true, acceptsTradeRequests: true }),
  getConversation: () => Promise.resolve({
    id: 'c1', participantAId: 'u1', participantBId: 'u2', createdAt: '2026-10-13T10:00:00Z',
    otherParticipant: { id: 'u2', username: 'bea' },
  }),
  getConversationMessages: (...a: unknown[]) => mockGetMessages(...a),
  getCommunityPost: () => Promise.resolve(null),
  getPotentialTrades: () => Promise.resolve([]),
  sendConversationMessage: (...a: unknown[]) => mockSend(...a),
};
const mockMarkRead = jest.fn();
const mockCollection = { p1: { pinId: 'p1', status: 'owned' } };
const mockEnsure = () => Promise.resolve();
const mockPin = {
  id: 'p1', title: 'Stitch Pin', collection: 'Set', brand: 'Disney', characters: ['Stitch'], images: [],
};
const mockPins = [mockPin];

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({ id: 'c1' }),
  useFocusEffect: () => {},
  Stack: { Screen: () => null },
}));
jest.mock('expo-image-picker', () => ({ launchImageLibraryAsync: jest.fn() }));
jest.mock('@/hooks/useCommunity', () => ({ useCommunity: () => ({ repo: mockRepo, userId: 'u1' }) }));
jest.mock('@/context/UnreadMessagesContext', () => ({ useUnreadMessages: () => ({ markRead: mockMarkRead }) }));
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ collection: mockCollection }),
}));
jest.mock('@/context/PinCatalogueContext', () => ({
  usePinCatalogue: () => ({ pins: mockPins, ensurePins: mockEnsure }),
}));

// Capture the 8 s poll callback and fire it by hand: deterministic, no fake timers.
let pollFns: Array<() => void> = [];
const poll = () => { pollFns[pollFns.length - 1]?.(); };

describe('Chat stale refresh (UXR-30)', () => {
  let unmount: () => void = () => {};
  beforeEach(() => {
    mockGetMessages.mockReset(); mockSend.mockReset(); pollFns = [];
    const realSetInterval = globalThis.setInterval;
    jest.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms === 8_000) { pollFns.push(fn); return 0 as never; }
      return (realSetInterval as (...a: unknown[]) => unknown)(fn, ms, ...rest) as never;
    }) as never);
  });
  afterEach(() => { unmount(); unmount = () => {}; jest.restoreAllMocks(); });

  it('a failed first load still shows the error state', async () => {
    mockGetMessages.mockRejectedValue(new Error('offline'));
    const ChatScreen = require('../app/community/chat/[id]').default;
    const view = await render(<ChatScreen />);
    unmount = view.unmount;
    await waitFor(() => expect(screen.queryByTestId('chat-messages')).toBeNull());
    expect(screen.queryByTestId('chat-stale')).toBeNull();
  });

  it('a rejected poll keeps messages and typed text, shows the stale line, and clears it on recovery', async () => {
    mockGetMessages.mockResolvedValueOnce([msg('m1', 'Hello there')]);
    const ChatScreen = require('../app/community/chat/[id]').default;
    const view = await render(<ChatScreen />);
    unmount = view.unmount;
    expect(await screen.findByText('Hello there')).toBeTruthy();
    await fireEvent.changeText(screen.getByPlaceholderText('Type a message…'), 'draft reply');

    mockGetMessages.mockRejectedValue(new Error('offline'));
    poll();
    expect(await screen.findByText("Can't refresh right now")).toBeTruthy();
    expect(screen.getByText('Hello there')).toBeTruthy();
    expect(screen.getByDisplayValue('draft reply')).toBeTruthy();

    mockGetMessages.mockResolvedValue([msg('m1', 'Hello there')]);
    poll();
    await waitFor(() => expect(screen.queryByTestId('chat-stale')).toBeNull());
    expect(screen.getByDisplayValue('draft reply')).toBeTruthy();
  });

  it('sharing pins keeps the typed text; a text send clears it', async () => {
    mockGetMessages.mockResolvedValue([msg('m1', 'Hello there')]);
    mockSend.mockImplementation((_c, _u, body: string, opts?: { pinIds?: string[] }) =>
      Promise.resolve({ ...msg('new', body), senderId: 'u1', pinIds: opts?.pinIds ?? [] }));
    const ChatScreen = require('../app/community/chat/[id]').default;
    const view = await render(<ChatScreen />);
    unmount = view.unmount;
    await fireEvent.changeText(await screen.findByPlaceholderText('Type a message…'), 'draft reply');

    await fireEvent.press(screen.getByLabelText('Add a photo or pins'));
    const addPin = await screen.findByText('Add Pin');
    await fireEvent.press(addPin);
    await waitFor(() => expect(screen.getByText('Share pins')).toBeTruthy());
    await fireEvent.press(await screen.findByText('Stitch Pin'));
    await fireEvent.press(screen.getByText('Share 1 Pin'));
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1));
    expect(mockSend.mock.calls[0][3]).toMatchObject({ messageType: 'pin_share' });
    expect(screen.getByDisplayValue('draft reply')).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Send'));
    await waitFor(() => expect(screen.queryByDisplayValue('draft reply')).toBeNull());
    expect(mockSend).toHaveBeenCalledTimes(2);
  });
});
