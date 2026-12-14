/**
 * Screenshot harness only: a tiny fixed repository for `?demo_trades=1` in
 * demo mode (lib/demoMode.ts), so trade and chat screens render without
 * Supabase. Never used by a real build (useMarketplace only returns it when
 * Supabase is not configured and demo mode is on).
 *
 *   /trade/demo-trade-rated         a completed trade the demo collector has rated
 *   /trade/demo-trade-deleted       a completed trade whose other collector deleted
 *                                   their account (the record kept, migration 128)
 *   /community/chat/demo-chat-match a chat opened from a match by an older build:
 *                                   one pin share holding both collectors' pins
 *
 * Any other method rejects, as an unreachable server would.
 */
import type {
  Conversation, ConversationMessage, IUserPinRepository, PotentialTradePin, Trade,
} from '@workspace/pin-repository';
import { DEMO_SESSION } from '@/lib/demoMode';
import { DEMO_WALL_FIXTURES } from '@/lib/demoWalls';

const ME = DEMO_SESSION.user.id;
const OTHER = '00000000-0000-4000-8000-0000000071a0';
const OTHER_NAME = 'pinpal';
const T = '2026-12-01T10:00:00.000Z';

const TRADE: Trade = {
  id: 'demo-trade-rated',
  initiatorId: ME,
  recipientId: OTHER,
  status: 'completed',
  initiatorPostedAt: T, recipientPostedAt: T, initiatorReceivedAt: T, recipientReceivedAt: T,
  items: [
    { id: 'demo-item-1', tradeId: 'demo-trade-rated', direction: 'offered', pinId: 'dp-004', pinhuntId: 'dp-004', title: 'Tinker Bell Sparkle Trail', quantity: 1, createdAt: T },
    { id: 'demo-item-2', tradeId: 'demo-trade-rated', direction: 'requested', pinId: 'dp-006', pinhuntId: 'dp-006', title: 'Dumbo Blue Sky Journey', quantity: 1, createdAt: T },
  ],
  messages: [],
  createdAt: T,
  updatedAt: T,
};

const TRADE_DELETED: Trade = {
  ...TRADE,
  id: 'demo-trade-deleted',
  recipientId: '',
  counterpartyDeleted: true,
  items: (TRADE.items ?? []).map(i => ({ ...i, id: `${i.id}-d`, tradeId: 'demo-trade-deleted' })),
};

const MATCH: PotentialTradePin[] = [
  { direction: 'they_have_i_want', pinId: 'dp-006', pinhuntId: 'dp-006', title: 'Dumbo Blue Sky Journey' },
  { direction: 'i_have_they_want', pinId: 'dp-004', pinhuntId: 'dp-004', title: 'Tinker Bell Sparkle Trail' },
];

const CONV: Conversation = {
  id: 'demo-chat-match',
  participantAId: OTHER,
  participantBId: ME,
  createdAt: T,
  lastMessageAt: T,
  otherParticipant: {
    id: OTHER, username: OTHER_NAME, internationalTradingEnabled: false,
    openToLocalTrades: false, openToPostalTrades: true,
  } as Conversation['otherParticipant'],
};

const msg = (id: string, minute: number, m: Partial<ConversationMessage>): ConversationMessage => ({
  id, conversationId: CONV.id, senderId: OTHER, body: '', messageType: 'text',
  pinIds: [], forTradePinIds: [], photoUrls: [],
  createdAt: `2026-12-01T10:0${minute}:00.000Z`, ...m,
});

const MESSAGES: ConversationMessage[] = [
  msg('demo-msg-1', 0, { body: "Hi! We match: you have a pin I'm after and I have one on your ISO." }),
  // How builds before the fix sent a match: one share with both collectors' pins.
  msg('demo-msg-2', 1, { messageType: 'pin_share', pinIds: ['dp-006', 'dp-004'] }),
];

const fixtures: Record<string, (...args: never[]) => Promise<unknown>> = {
  getTrade: async (id: string) => (id === TRADE.id ? TRADE : id === TRADE_DELETED.id ? TRADE_DELETED : null),
  hasRatedTrade: async () => true,
  getConversationIdForTrade: async () => null,
  getProfileUsername: async () => OTHER_NAME,
  getPotentialTrades: async () => MATCH,
  getConversation: async (id: string) => (id === CONV.id ? CONV : null),
  getConversationMessages: async (id: string) => (id === CONV.id ? MESSAGES : []),
  getContactPreferences: async () => ({ acceptsMessages: true, acceptsTradeRequests: true }),
  getCommunityPost: async () => null,
  // Admin moderation (`?demo_admin=1&demo_walls=1`): nothing else reported, so only wall reports show.
  getCommunityFeed: async () => [],
  getPostReportSummaries: async () => [],
  getReportedComments: async () => [],
  // A trade with pinpal and one whose other collector deleted their account (128).
  getUserTrades: async () => [{ ...TRADE, otherUsername: OTHER_NAME }, TRADE_DELETED],
  // A report kept after the reported collector deleted their account (128).
  getUserReports: async () => [
    { id: 'demo-report-deleted', target: 'profile', reporterId: OTHER, reportedUserId: '', reason: 'Rude in chat', createdAt: T },
  ],
  getSuspensions: async () => [],
  // `?demo_walls=1`: wall screens (lib/demoWalls.ts).
  ...DEMO_WALL_FIXTURES,
};

export function createDemoTradeRepository(): IUserPinRepository {
  return new Proxy(fixtures, {
    get(target, key) {
      if (typeof key !== 'string' || key === 'then') return undefined;
      return target[key] ?? (async () => { throw new Error('Not available in the demo.'); });
    },
  }) as unknown as IUserPinRepository;
}
