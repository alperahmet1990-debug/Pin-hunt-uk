/**
 * Pure helpers for "eBay, to check" by seller (#1062): grid sizing, the
 * seller row's progress, and what a key press does in the large view.
 * Kept apart from the components so they can be unit-tested directly.
 */

/** Quick reasons for taking a seller photo down (saved with the decision). */
export const PHOTO_REMOVE_REASONS = ['Wrong pin', 'Backing card or stand', 'Poor quality', 'Not the seller’s photo'];

/** Smallest tile width on the seller grid (pt). */
export const MIN_TILE = 170;
/** Gap between tiles (pt). */
export const TILE_GAP = 12;

/** Columns and tile width for a grid this wide: as many ≥ MIN_TILE tiles as fit, never fewer than 2. */
export function gridLayout(width: number, min = MIN_TILE, gap = TILE_GAP) {
  const columns = Math.max(2, Math.floor((width + gap) / (min + gap)));
  const tile = Math.floor((width - gap * (columns - 1)) / columns);
  return { columns, tile: Math.max(0, tile) };
}

export interface SellerRow {
  /** null: photos whose batch has no seller. */
  seller: string | null;
  to_review: number;
  confirmed: number;
  removed: number;
  /** Kept but not on a pin yet (Publish or Reject). Missing from an older server. */
  waiting?: number;
  /** A few photos still to check (public URLs). */
  samples: string[];
}

/** What the seller row is called on screen. */
export const sellerName = (seller: string | null) => seller ?? 'No seller';

/** Test id part for a seller row ("none" for no seller, so it can't clash with a real name). */
export const sellerTestId = (seller: string | null) => (seller === null ? 'none' : seller);

/** The /review/photos query for one seller (a seller literally named "No seller" stays separate). */
export const sellerQuery = (seller: string | null) =>
  (seller === null ? 'noSeller=1' : `seller=${encodeURIComponent(seller)}`);

type Counts = Pick<SellerRow, 'to_review' | 'confirmed' | 'removed' | 'waiting'>;

/** How far through a seller is: decided of all, 0–1. Photos waiting to go live still need you. */
export function sellerProgress(row: Counts) {
  const total = row.to_review + row.confirmed + row.removed + (row.waiting ?? 0);
  return total ? (row.confirmed + row.removed) / total : 1;
}

/** "N to check · N kept · N removed", then "· N waiting to go live" when there are some. */
export function sellerCounts(row: Counts) {
  const n = (v: number) => v.toLocaleString();
  const base = `${n(row.to_review)} to check · ${n(row.confirmed)} kept · ${n(row.removed)} removed`;
  return row.waiting ? `${base} · ${n(row.waiting)} waiting to go live` : base;
}

export type ViewerKey =
  | { do: 'keep' } | { do: 'remove' } | { do: 'reason'; index: number }
  | { do: 'undo' } | { do: 'next' } | { do: 'previous' } | { do: 'close' };

/**
 * What a key does in the large view (web / iPad keyboard): K keep, R remove
 * (then 1–4 for the reason), U undo, ←/→ previous/next, Esc close.
 * `reasons` is true while the reason chips are showing.
 */
export function viewerKey(key: string, reasons: boolean, reasonCount: number): ViewerKey | null {
  const k = key.length === 1 ? key.toLowerCase() : key;
  if (k === 'k') return { do: 'keep' };
  if (k === 'r') return { do: 'remove' };
  if (k === 'u') return { do: 'undo' };
  if (k === 'ArrowRight') return { do: 'next' };
  if (k === 'ArrowLeft') return { do: 'previous' };
  if (k === 'Escape') return { do: 'close' };
  if (reasons && /^[1-9]$/.test(k) && Number(k) <= reasonCount) return { do: 'reason', index: Number(k) - 1 };
  return null;
}
