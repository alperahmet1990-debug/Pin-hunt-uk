/**
 * "Update your collection?" after a trade completes (WP1 step 3).
 *
 * Built from the agreed pins (migration 070) and the collector's collection:
 *   - Pins they sent: For Trade copies leave first, then kept ones; the pin
 *     leaves when that was the last copy (an Owned + ISO pin stays on the ISO).
 *   - Pins they received: mark Owned, or add the copies to a pin they
 *     already hold (never as For Trade copies). An ISO-only pin comes off the
 *     ISO; an Owned + ISO pin gets a separate "Take off your ISO" row (#1098).
 *
 * Rows are applied in order on a working copy, so a pin on both sides, or
 * the same pin twice, ends up right. The result is one restoreEntries call,
 * and its snapshots are the Undo.
 */
import type { TradeItem } from '@workspace/pin-repository';
import type { CollectionEntry, CollectionMap } from '@/types/collection';
import { sideFor, type TradeSide } from '@/utils/tradeItems';
import {
  MAX_COPIES, entryFromHolding, holdingOf, holdsSomething, isHeld, withoutSplit, type Holding,
} from '@/utils/holding';

export interface CollectionUpdateRow {
  key: string;
  pinhuntId: string;
  title: string;
  side: TradeSide;
  quantity: number;
  /** What ticking it does, e.g. "Remove from your collection". */
  action: string;
  /**
   * 'iso': the separate "Take off your ISO" row for a received pin that was
   * Owned + ISO. Untick it to keep hunting an upgrade (#1098).
   */
  kind?: 'copies' | 'iso';
}

type RowInput = { side: TradeSide; quantity: number; kind?: 'copies' | 'iso' };
const copiesWord = (n: number) => `${n} ${n === 1 ? 'copy' : 'copies'}`;

/** The holding after sending copies: For Trade copies leave first, then kept ones. */
function afterSend(h: Holding, quantity: number): Holding {
  const owned = Math.max(0, h.owned - quantity);
  const forTrade = Math.max(0, Math.min(owned, h.forTrade - quantity));
  return { ...h, owned, forTrade };
}

/** The holding after receiving copies. A trade never adds For Trade copies. */
function afterReceive(h: Holding | null, quantity: number): Holding {
  if (!h || !isHeld(h)) return { owned: quantity, forTrade: 0, iso: false, isoNote: null };
  // Keeps an Owned + ISO pin on the ISO; the separate 'iso' row takes it off.
  // With splits off, an all-For-Trade pin stays all For Trade.
  return withoutSplit({ ...h, owned: Math.min(MAX_COPIES, h.owned + quantity) });
}

function describe(row: RowInput, entry: CollectionEntry | undefined): string | null {
  const h = holdingOf(entry);
  if (row.kind === 'iso') return 'Take off your ISO';
  if (row.side === 'give') {
    if (!isHeld(h)) return null; // Nothing to take off.
    const after = afterSend(h!, row.quantity);
    if (after.owned === 0) return h!.iso ? 'Remove your copies (stays on your ISO)' : 'Remove from your collection';
    const split = after.forTrade > 0 && after.forTrade < after.owned;
    return split ? `Keep ${after.owned}, ${after.forTrade} for trade` : `Keep ${copiesWord(after.owned)}`;
  }
  if (isHeld(h)) return `Add to your copies (${Math.min(MAX_COPIES, h!.owned + row.quantity)} in all)`;
  return h?.iso ? 'Mark Owned and take off your ISO' : 'Mark Owned';
}

/** One row's effect on an entry, or undefined when the pin leaves the collection. */
function applyRow(
  row: { pinhuntId: string; side: TradeSide; quantity: number; kind?: 'copies' | 'iso' },
  entry: CollectionEntry | undefined,
  now: string,
): CollectionEntry | undefined {
  const h = holdingOf(entry);
  const base = { notes: entry?.notes ?? '', dateAdded: entry?.dateAdded ?? now };
  let next: Holding | null;
  if (row.kind === 'iso') next = h ? { ...h, iso: false, isoNote: null } : null;
  else if (row.side === 'give') next = isHeld(h) ? afterSend(h!, row.quantity) : h;
  else next = afterReceive(h, row.quantity);
  if (!next || !holdsSomething(next)) return undefined;
  return entryFromHolding(row.pinhuntId, next, base);
}

/**
 * The rows to offer, pre-ticked. Pins with nothing to change are left out.
 * Each row is worded from the collection as the rows before it leave it, so
 * a pin on both sides reads the way it will end up.
 */
export function collectionUpdateRows(
  items: TradeItem[], viewerIsInitiator: boolean, collection: CollectionMap,
): CollectionUpdateRow[] {
  const rows: CollectionUpdateRow[] = [];
  const working: Record<string, CollectionEntry | undefined> = {};
  const current = (pinId: string) => (pinId in working ? working[pinId] : collection[pinId]);
  for (const item of items) {
    if (!item.pinhuntId) continue;
    const side = sideFor(item.direction, viewerIsInitiator);
    const quantity = Math.max(1, item.quantity ?? 1);
    const entry = current(item.pinhuntId);
    const action = describe({ side, quantity }, entry);
    if (!action) continue;
    const row = {
      key: `${side}:${item.pinhuntId}:${item.id}`,
      pinhuntId: item.pinhuntId,
      title: item.title ?? item.pinhuntId,
      side,
      quantity,
      action,
    };
    rows.push(row);
    working[item.pinhuntId] = applyRow(row, entry, '');
    // Received a pin that was Owned + ISO: taking it off the ISO is its own
    // row, ticked by default, so the collector can keep hunting an upgrade.
    const h = holdingOf(entry);
    if (side === 'get' && isHeld(h) && h!.iso) {
      const isoRow = { ...row, key: `iso:${item.pinhuntId}:${item.id}`, kind: 'iso' as const, action: 'Take off your ISO' };
      rows.push(isoRow);
      working[item.pinhuntId] = applyRow(isoRow, working[item.pinhuntId], '');
    }
  }
  return rows;
}

/**
 * The new entries for the ticked rows, and the snapshots that undo them.
 * Both are restoreEntries input: [pinId, entry or undefined to remove].
 */
export function planCollectionUpdate(
  rows: CollectionUpdateRow[], ticked: Set<string>, collection: CollectionMap, now = new Date().toISOString(),
): { apply: Array<[string, CollectionEntry | undefined]>; undo: Array<[string, CollectionEntry | undefined]> } {
  const working: Record<string, CollectionEntry | undefined> = {};
  const touched: string[] = [];
  const current = (pinId: string) => (pinId in working ? working[pinId] : collection[pinId]);

  for (const row of rows) {
    if (!ticked.has(row.key)) continue;
    if (!touched.includes(row.pinhuntId)) touched.push(row.pinhuntId);
    working[row.pinhuntId] = applyRow(row, current(row.pinhuntId), now);
  }

  return {
    apply: touched.map(pinId => [pinId, working[pinId]]),
    undo: touched.map(pinId => [pinId, collection[pinId]]),
  };
}

/** Remembers, per collector and trade, that they answered the sheet (updated or "Not Now"). */
export const collectionUpdateOfferedKey = (userId: string, tradeId: string) =>
  `@pinhunt_trade_collection_update_v1:${userId}:${tradeId}`;

/**
 * Remembers, per collector and trade, that the update was applied, so the
 * same trade can't be applied twice. Undo clears it.
 */
export const collectionUpdateAppliedKey = (userId: string, tradeId: string) =>
  `@pinhunt_trade_collection_applied_v1:${userId}:${tradeId}`;
