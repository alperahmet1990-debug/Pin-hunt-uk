/**
 * WP1 / #32: the pins in a trade, from the viewer's side (migration 070).
 */
import type { ConversationMessage, PotentialTradePin, TradeItem } from '@workspace/pin-repository';
import {
  MATCH_OFFER_SHARE_BODY, MATCH_WANTED_SHARE_BODY,
  chatPinChoices, choiceKey, directionFor, matchPinChoices, mergeChoices, preselectedKeys,
  selectionProblem, sideFor, toTradeItemInputs, tradeHasPins, tradeItemChoices,
} from '../tradeItems';

const share = (id: string, senderId: string, pinIds: string[], minute: number): ConversationMessage => ({
  id, conversationId: 'c1', senderId, body: '', messageType: 'pin_share', pinIds, forTradePinIds: [], photoUrls: [],
  createdAt: `2026-11-09T10:${String(minute).padStart(2, '0')}:00Z`,
});

describe('sides and directions', () => {
  it("maps the viewer's give/get to the server's offered/requested, whichever side they are on", () => {
    expect(directionFor('give', true)).toBe('offered');
    expect(directionFor('get', true)).toBe('requested');
    expect(directionFor('give', false)).toBe('requested');
    expect(directionFor('get', false)).toBe('offered');
    for (const initiator of [true, false]) {
      for (const side of ['give', 'get'] as const) expect(sideFor(directionFor(side, initiator), initiator)).toBe(side);
    }
  });
});

describe('chatPinChoices', () => {
  it('puts my shares on give and theirs on get, newest first, once each', () => {
    const msgs = [
      share('m1', 'me', ['PHUK-1', 'PHUK-2'], 1),
      share('m2', 'them', ['PHUK-3'], 2),
      share('m3', 'me', ['PHUK-2'], 3),
      { ...share('m4', 'them', [], 4), messageType: 'text' as const, body: 'hi' },
    ];
    expect(chatPinChoices(msgs, 'me')).toEqual([
      { pinhuntId: 'PHUK-2', side: 'give' },
      { pinhuntId: 'PHUK-3', side: 'get' },
      { pinhuntId: 'PHUK-1', side: 'give' },
    ]);
  });
});

describe('chatPinChoices for a chat started from a match', () => {
  // The opener ('op') wants PHUK-T1/T2, which the recipient ('rc') has; the
  // recipient wants PHUK-M1, which the opener has (For Trade).
  const matchFor = (viewer: 'op' | 'rc'): PotentialTradePin[] => [
    { direction: viewer === 'op' ? 'they_have_i_want' : 'i_have_they_want', pinId: 'u1', pinhuntId: 'PHUK-T1', title: 'T1' },
    { direction: viewer === 'op' ? 'they_have_i_want' : 'i_have_they_want', pinId: 'u2', pinhuntId: 'PHUK-T2', title: 'T2' },
    { direction: viewer === 'op' ? 'i_have_they_want' : 'they_have_i_want', pinId: 'u3', pinhuntId: 'PHUK-M1', title: 'M1' },
  ];
  // Older builds: one share from the opener with both sides' pins.
  const oldOpener = { ...share('m1', 'op', ['PHUK-T1', 'PHUK-T2', 'PHUK-M1'], 1), forTradePinIds: ['PHUK-M1'] };
  const sorted = (choices: { pinhuntId: string; side: 'give' | 'get' }[]) => choices.map(choiceKey).sort();

  it('old combined share, viewer = opener: their pins to get, mine to give', () => {
    expect(sorted(chatPinChoices([oldOpener], 'op', { match: matchFor('op') })))
      .toEqual(['get:PHUK-T1', 'get:PHUK-T2', 'give:PHUK-M1']);
  });

  it('old combined share, viewer = recipient: my pins to give, theirs to get', () => {
    expect(sorted(chatPinChoices([oldOpener], 'rc', { match: matchFor('rc') })))
      .toEqual(['get:PHUK-M1', 'give:PHUK-T1', 'give:PHUK-T2']);
  });

  it('old combined share with no match left: For Trade flags and the viewer ISO still place the pins', () => {
    expect(sorted(chatPinChoices([oldOpener], 'op', { viewerStatus: id => (id.startsWith('PHUK-T') ? 'wanted' : undefined) })))
      .toEqual(['get:PHUK-T1', 'get:PHUK-T2', 'give:PHUK-M1']);
  });

  it('new format: the wanted and offer shares say whose pins they are, for both viewers, without a match', () => {
    const msgs = [
      { ...share('m1', 'op', ['PHUK-T1', 'PHUK-T2'], 1), body: MATCH_WANTED_SHARE_BODY },
      { ...share('m2', 'op', ['PHUK-M1'], 2), body: MATCH_OFFER_SHARE_BODY },
    ];
    expect(sorted(chatPinChoices(msgs, 'op'))).toEqual(['get:PHUK-T1', 'get:PHUK-T2', 'give:PHUK-M1']);
    expect(sorted(chatPinChoices(msgs, 'rc'))).toEqual(['get:PHUK-M1', 'give:PHUK-T1', 'give:PHUK-T2']);
  });

  it("a share's body text cannot override the match or the sender's For Trade flags", () => {
    // The recipient sends their own For Trade pins (T1) and the opener's pin
    // (M1) but labels the share "Your pins I'm looking for" to flip sides.
    const crafted = { ...share('m9', 'rc', ['PHUK-T1', 'PHUK-M1'], 3), body: MATCH_WANTED_SHARE_BODY, forTradePinIds: ['PHUK-T1'] };
    // With the match: both pins land where the match says, for the opener.
    expect(sorted(chatPinChoices([crafted], 'op', { match: matchFor('op') })))
      .toEqual(['get:PHUK-T1', 'give:PHUK-M1']);
    // Without the match: the For Trade flag still wins for T1.
    expect(sorted(chatPinChoices([crafted], 'op')))
      .toEqual(['get:PHUK-T1', 'give:PHUK-M1']);
  });

  it('ordinary shares stay on the sender side, and a match pin on both sides falls back to the sender', () => {
    const msgs = [share('m1', 'op', ['PHUK-X'], 1), share('m2', 'rc', ['PHUK-Y'], 2)];
    const both: PotentialTradePin[] = [
      { direction: 'i_have_they_want', pinId: 'u', pinhuntId: 'PHUK-X', title: 'X' },
      { direction: 'they_have_i_want', pinId: 'u', pinhuntId: 'PHUK-X', title: 'X' },
    ];
    expect(sorted(chatPinChoices(msgs, 'op', { match: both }))).toEqual(['get:PHUK-Y', 'give:PHUK-X']);
  });

  it('preselects the corrected sides over the match', () => {
    const chat = chatPinChoices([oldOpener], 'rc', { match: matchFor('rc') });
    expect([...preselectedKeys(chat, matchPinChoices(matchFor('rc')))].sort())
      .toEqual(['get:PHUK-M1', 'give:PHUK-T1', 'give:PHUK-T2']);
  });
});

describe('choosing what to tick', () => {
  const match: PotentialTradePin[] = [
    { direction: 'i_have_they_want', pinId: 'u1', pinhuntId: 'PHUK-8', title: 'Mine' },
    { direction: 'they_have_i_want', pinId: 'u2', pinhuntId: 'PHUK-9', title: 'Theirs' },
  ];

  it('prefers the pins shared in chat, and falls back to the collection match', () => {
    const chat = [{ pinhuntId: 'PHUK-1', side: 'give' as const }];
    expect([...preselectedKeys(chat, matchPinChoices(match))]).toEqual(['give:PHUK-1']);
    expect([...preselectedKeys([], matchPinChoices(match))]).toEqual(['give:PHUK-8', 'get:PHUK-9']);
  });

  it('ticks at most 12 each way', () => {
    const many = Array.from({ length: 15 }, (_, i) => ({ pinhuntId: `PHUK-${i}`, side: 'give' as const }));
    expect(preselectedKeys(many, []).size).toBe(12);
  });

  it('merges lists without duplicates and fills in titles', () => {
    const merged = mergeChoices([{ pinhuntId: 'PHUK-8', side: 'give' }], matchPinChoices(match));
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ pinhuntId: 'PHUK-8', side: 'give', title: 'Mine' });
  });
});

describe('sending and checking a selection', () => {
  const choices = [
    { pinhuntId: 'PHUK-1', side: 'give' as const },
    { pinhuntId: 'PHUK-2', side: 'get' as const },
  ];

  it('sends only ticked pins, as the server directions', () => {
    const selected = new Set([choiceKey(choices[1])]);
    expect(toTradeItemInputs(choices, selected, true)).toEqual([{ pinhuntId: 'PHUK-2', direction: 'requested' }]);
    expect(toTradeItemInputs(choices, selected, false)).toEqual([{ pinhuntId: 'PHUK-2', direction: 'offered' }]);
  });

  it('needs at least one pin, and at most 12 each way', () => {
    expect(selectionProblem(choices, new Set())).toBe('Choose at least one pin.');
    expect(selectionProblem(choices, new Set(['give:PHUK-1']))).toBeNull();
    const many = Array.from({ length: 13 }, (_, i) => ({ pinhuntId: `P${i}`, side: 'get' as const }));
    expect(selectionProblem(many, new Set(many.map(choiceKey)))).toBe('Up to 12 pins each way.');
  });

  it('reads the pins already in a trade back from the viewer side', () => {
    const items: TradeItem[] = [
      { id: 'i1', tradeId: 't1', direction: 'offered', pinhuntId: 'PHUK-1', title: 'A', quantity: 1, createdAt: '' },
      { id: 'i2', tradeId: 't1', direction: 'requested', pinhuntId: 'PHUK-2', quantity: 1, createdAt: '' },
    ];
    expect(tradeItemChoices(items, false).map(choiceKey)).toEqual(['get:PHUK-1', 'give:PHUK-2']);
    expect(tradeHasPins(items)).toBe(true);
    expect(tradeHasPins(undefined)).toBe(false);
  });
});
