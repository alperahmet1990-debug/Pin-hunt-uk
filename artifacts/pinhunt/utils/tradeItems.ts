/**
 * The pins in a trade (migration 070), from the viewer's side.
 *
 * The server stores 'offered' (from the collector who proposed) and
 * 'requested' (from the other collector). On screen the viewer sees
 * "I'll give" and "I'd like", whichever side of the trade they are on.
 * All pins are identified by PinHunt ID, as chat pin shares are.
 */
import type {
  ConversationMessage, PotentialTradePin, TradeItem, TradeItemInput,
} from '@workspace/pin-repository';

export type TradeSide = 'give' | 'get';

/** A pin that can be put in the trade, and the side it would go on. */
export interface TradePinChoice {
  pinhuntId: string;
  side: TradeSide;
  title?: string;
  imageUrl?: string;
}

/** Up to 12 pins each way (trade_write_items). */
export const MAX_TRADE_PINS_PER_SIDE = 12;

export function directionFor(side: TradeSide, viewerIsInitiator: boolean): TradeItem['direction'] {
  return (side === 'give') === viewerIsInitiator ? 'offered' : 'requested';
}

export function sideFor(direction: TradeItem['direction'], viewerIsInitiator: boolean): TradeSide {
  return (direction === 'offered') === viewerIsInitiator ? 'give' : 'get';
}

/** Choice key: the same pin can be on both sides. */
export const choiceKey = (c: { pinhuntId: string; side: TradeSide }) => `${c.side}:${c.pinhuntId}`;

/**
 * Bodies of the two pin shares a chat started from a trade match sends
 * (start-conversation). They say whose pins each share holds, so the
 * proposal can put them on the right side for both collectors.
 */
export const MATCH_WANTED_SHARE_BODY = "Your pins I'm looking for";
export const MATCH_OFFER_SHARE_BODY = "My pins you're looking for";

/** What else the chat screen knows when placing shared pins. */
export interface ChatPinContext {
  /** The collection match between the two collectors, from the viewer's side. */
  match?: PotentialTradePin[];
  /** The viewer's own collection status for a pin, by PinHunt ID. */
  viewerStatus?: (pinhuntId: string) => string | undefined;
}

/**
 * Pins shared in the chat, each on the side it belongs to. Newest share first.
 *
 * A share usually holds pins from the sender's own collection, but a chat
 * started from a match by older builds sent ONE share with both the other
 * collector's pins and the opener's. So the side is decided per pin, by the
 * first rule that applies:
 *   1. The collection match has the pin one way only: that way.
 *   2. The sender flagged the pin For Trade when sharing (checked server-side
 *      against the sender's own collection, migration 032): it's the sender's.
 *   3. The share's body is one of the match share bodies above: the "wanted"
 *      share holds the other collector's pins, the "offer" share the sender's.
 *   4. The viewer has the pin on their ISO: it's one to get.
 *   5. Otherwise it's the sender's pin.
 * The body is free text the sender controls, so it only decides when the
 * match and the For Trade flags say nothing; it can never override them.
 * A pin of the sender's is one the viewer gives when the viewer sent it,
 * and one the viewer gets when the other collector sent it.
 */
export function chatPinChoices(
  messages: ConversationMessage[],
  viewerId: string | null | undefined,
  context: ChatPinContext = {},
): TradePinChoice[] {
  const matchSides = new Map<string, Set<TradeSide>>();
  for (const c of matchPinChoices(context.match ?? [])) {
    const sides = matchSides.get(c.pinhuntId) ?? new Set<TradeSide>();
    sides.add(c.side);
    matchSides.set(c.pinhuntId, sides);
  }
  const out: TradePinChoice[] = [];
  const seen = new Set<string>();
  const newestFirst = [...messages].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const msg of newestFirst) {
    if (msg.messageType !== 'pin_share') continue;
    const sentByViewer = msg.senderId === viewerId;
    const sendersSide: TradeSide = sentByViewer ? 'give' : 'get';
    const othersSide: TradeSide = sentByViewer ? 'get' : 'give';
    for (const pinhuntId of msg.pinIds) {
      const matched = matchSides.get(pinhuntId);
      let side: TradeSide;
      if (matched?.size === 1) side = [...matched][0];
      else if (msg.forTradePinIds.includes(pinhuntId)) side = sendersSide;
      else if (msg.body === MATCH_WANTED_SHARE_BODY) side = othersSide;
      else if (msg.body === MATCH_OFFER_SHARE_BODY) side = sendersSide;
      else if (context.viewerStatus?.(pinhuntId) === 'wanted') side = 'get';
      else side = sendersSide;
      const key = choiceKey({ pinhuntId, side });
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ pinhuntId, side });
    }
  }
  return out;
}

/** The collection match between the two collectors (get_potential_trades). */
export function matchPinChoices(pins: PotentialTradePin[]): TradePinChoice[] {
  return pins.map(p => ({
    pinhuntId: p.pinhuntId,
    side: p.direction === 'i_have_they_want' ? 'give' : 'get',
    title: p.title,
    imageUrl: p.imageUrl,
  }));
}

/** The pins already in a trade, from the viewer's side. */
export function tradeItemChoices(items: TradeItem[] | undefined, viewerIsInitiator: boolean): TradePinChoice[] {
  return (items ?? [])
    .filter(i => !!i.pinhuntId)
    .map(i => ({ pinhuntId: i.pinhuntId!, side: sideFor(i.direction, viewerIsInitiator), title: i.title }));
}

/** Merge lists, first one wins for each pin and side; later lists fill in titles and images. */
export function mergeChoices(...lists: TradePinChoice[][]): TradePinChoice[] {
  const byKey = new Map<string, TradePinChoice>();
  for (const list of lists) {
    for (const c of list) {
      const key = choiceKey(c);
      const had = byKey.get(key);
      byKey.set(key, had ? { ...had, title: had.title ?? c.title, imageUrl: had.imageUrl ?? c.imageUrl } : c);
    }
  }
  return [...byKey.values()];
}

/**
 * What to tick before the collector changes anything: the pins shared in the
 * chat if there are any, otherwise the collection match. At most 12 each way.
 */
export function preselectedKeys(chat: TradePinChoice[], match: TradePinChoice[]): Set<string> {
  const source = chat.length > 0 ? chat : match;
  const counts: Record<TradeSide, number> = { give: 0, get: 0 };
  const keys = new Set<string>();
  for (const c of source) {
    if (counts[c.side] >= MAX_TRADE_PINS_PER_SIDE) continue;
    counts[c.side] += 1;
    keys.add(choiceKey(c));
  }
  return keys;
}

/** The server payload for the ticked choices. */
export function toTradeItemInputs(
  choices: TradePinChoice[], selected: Set<string>, viewerIsInitiator: boolean,
): TradeItemInput[] {
  return choices
    .filter(c => selected.has(choiceKey(c)))
    .map(c => ({ pinhuntId: c.pinhuntId, direction: directionFor(c.side, viewerIsInitiator) }));
}

/** Why the selection can't be sent yet, or null when it can. */
export function selectionProblem(choices: TradePinChoice[], selected: Set<string>): string | null {
  const picked = choices.filter(c => selected.has(choiceKey(c)));
  if (picked.length === 0) return 'Choose at least one pin.';
  for (const side of ['give', 'get'] as const) {
    if (picked.filter(c => c.side === side).length > MAX_TRADE_PINS_PER_SIDE) {
      return `Up to ${MAX_TRADE_PINS_PER_SIDE} pins each way.`;
    }
  }
  return null;
}

/** Proposals from builds before 070, and trades with no pins yet. */
export function tradeHasPins(items: TradeItem[] | undefined): boolean {
  return (items?.length ?? 0) > 0;
}
