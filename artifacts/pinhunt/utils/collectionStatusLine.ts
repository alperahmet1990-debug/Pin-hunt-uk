import type { CollectionStatus } from '@/types/pin';

/**
 * The one-line collection summary on Pin detail. For Trade pins are owned
 * pins (as on My Collection, Sets and Home), so they report their quantity;
 * ISO stays a separate, wanted state.
 */
/**
 * `iso`: also on the ISO (Owned + ISO, #1098).
 * `splitCopies`: For Trade copies when only some are (splitForTrade).
 */
export function collectionStatusLine(status: CollectionStatus | undefined, quantity = 1, iso = false, splitCopies?: number): string | null {
  const qty = Math.max(1, quantity);
  switch (status) {
    case 'owned':
      return iso ? `You own ${qty} · on your ISO` : `You own ${qty}`;
    case 'for_trade':
      if (splitCopies) return `You own ${qty} · ${splitCopies} for trade`;
      return qty === 1 ? 'You own 1 · for trade' : `You own ${qty} · all for trade`;
    case 'wanted':
      return 'On your ISO';
    default:
      return null;
  }
}
