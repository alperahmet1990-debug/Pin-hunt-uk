/**
 * Per-copy inventory (#1098, design: docs/design/per-copy-inventory.md).
 *
 * A holding is what a collector has of one pin:
 *   owned     every copy held, For Trade copies included (0..999)
 *   forTrade  how many of those they'd trade (0..owned)
 *   iso       looking for it, independent of the copies (Owned + ISO allowed)
 *   isoNote   owner-only note on an ISO, e.g. "upgrade"
 * Kept copies are owned − forTrade, derived and never stored.
 *
 * `status` and `quantity` stay on every CollectionEntry for the screens that
 * still read them. They are derived from the holding exactly as the server
 * trigger derives them (migration 119), so app and server always agree.
 * fromLegacy mirrors the server's adapter table: the same rows are tested in
 * utils/__tests__/holding.test.ts and supabase/verify/119_verify.mjs.
 */
import type { CollectionStatus } from '@/types/pin';
import type { CollectionEntry } from '@/types/collection';
import { PER_COPY_SPLITS } from '@/constants/clientApi';
import { demoSplits } from '@/lib/demoMode';

export interface Holding {
  owned: number;
  forTrade: number;
  iso: boolean;
  isoNote?: string | null;
}

export const MAX_COPIES = 999;
export const ISO_NOTE_MAX = 60;
export const EMPTY_HOLDING: Holding = { owned: 0, forTrade: 0, iso: false, isoNote: null };

const clampCopies = (n: unknown) => {
  const v = Math.trunc(Number(n));
  return Number.isFinite(v) ? Math.min(MAX_COPIES, Math.max(0, v)) : 0;
};

/**
 * Makes any holding-shaped value valid: copies in range, For Trade within the
 * copies, no ISO while copies are For Trade (V1 rule), note only with ISO.
 */
export function normaliseHolding(h: Partial<Holding> | null | undefined): Holding {
  const owned = clampCopies(h?.owned);
  const forTrade = Math.min(clampCopies(h?.forTrade), owned);
  let iso = Boolean(h?.iso);
  if (iso && forTrade > 0) iso = false;
  const note = iso && typeof h?.isoNote === 'string' ? h.isoNote.trim().slice(0, ISO_NOTE_MAX) : '';
  return { owned, forTrade, iso, isoNote: note || null };
}

/** True when the holding is something worth keeping a row for. */
export function holdsSomething(h: Holding | null | undefined): boolean {
  return !!h && (h.owned > 0 || h.iso);
}

export function isHeld(h: Holding | null | undefined): boolean {
  return !!h && h.owned > 0;
}

export function keptCopies(h: Holding | null | undefined): number {
  return h ? Math.max(0, h.owned - h.forTrade) : 0;
}

/** The single legacy status the server derives (119's trigger). */
export function legacyStatusOf(h: Holding | null | undefined): CollectionStatus {
  if (!holdsSomething(h)) return 'none';
  if (h!.forTrade > 0) return 'for_trade';
  if (h!.owned > 0) return 'owned';
  return 'wanted';
}

export function legacyQuantityOf(h: Holding | null | undefined): number {
  return Math.max(1, h?.owned ?? 0);
}

/**
 * The holding a legacy (status, quantity) write produces, given what is held
 * now. Mirrors the server adapter (migration 119); `null` means no row.
 */
export function fromLegacy(
  existing: Holding | null | undefined,
  status: CollectionStatus | string,
  quantity?: number,
): Holding | null {
  const q = Math.min(MAX_COPIES, Math.max(1, Math.trunc(Number(quantity)) || 1));
  const e = existing && holdsSomething(existing) ? existing : null;
  switch (status) {
    case 'none':
      return null;
    case 'wanted':
      return { owned: 0, forTrade: 0, iso: true, isoNote: e?.iso ? e.isoNote ?? null : null };
    case 'owned': {
      // Copies held already: keep the ISO (Owned + ISO). ISO only: got it.
      const keepIso = !!e && e.owned > 0 && e.iso;
      return { owned: q, forTrade: 0, iso: keepIso, isoNote: keepIso ? e!.isoNote ?? null : null };
    }
    case 'for_trade': {
      const split = !!e && e.forTrade > 0 && e.forTrade < e.owned;
      // A split row changed by a legacy count moves kept copies first.
      return { owned: q, forTrade: split ? Math.min(e!.forTrade, q) : q, iso: false, isoNote: null };
    }
    default:
      throw new Error(`invalid status ${String(status)}`);
  }
}

/** Reads a holding from an entry, falling back to its legacy fields. */
export function holdingOf(entry: Partial<Holding> & { status?: string; quantity?: number } | null | undefined): Holding | null {
  if (!entry) return null;
  if (typeof entry.owned === 'number' && typeof entry.forTrade === 'number' && typeof entry.iso === 'boolean') {
    const h = normaliseHolding(entry);
    return holdsSomething(h) ? h : null;
  }
  if (!entry.status || entry.status === 'none') return null;
  try {
    return fromLegacy(null, entry.status, entry.quantity);
  } catch {
    return null;
  }
}

export function sameHolding(a: Holding | null | undefined, b: Holding | null | undefined): boolean {
  if (!holdsSomething(a) || !holdsSomething(b)) return !holdsSomething(a) && !holdsSomething(b);
  return a!.owned === b!.owned && a!.forTrade === b!.forTrade && a!.iso === b!.iso
    && (a!.isoNote ?? null) === (b!.isoNote ?? null);
}

/** "You own 3 · 1 for trade · on your ISO" style parts, for status lines. */
export function holdingSummary(h: Holding | null | undefined): string[] {
  if (!holdsSomething(h)) return [];
  const parts: string[] = [];
  if (h!.owned > 0) parts.push(`You own ${h!.owned}`);
  if (h!.forTrade > 0) parts.push(h!.forTrade === h!.owned && h!.owned === 1 ? 'for trade' : `${h!.forTrade} for trade`);
  if (h!.iso) parts.push(h!.owned > 0 ? 'on your ISO' : 'On your ISO');
  return parts;
}

/**
 * Whether this build writes split rows. Read PER_COPY_SPLITS through this so
 * tests can turn splits on; the demo hook works only in screenshot demo mode
 * (no Supabase).
 */
export function perCopySplitsEnabled(): boolean {
  // Optional call: test mocks of demoMode may leave the hook out.
  return PER_COPY_SPLITS || demoSplits?.() === true;
}

/**
 * While the server refuses split rows (PER_COPY_SPLITS off: the temporary
 * no-split CHECK from migration 119), a pin is either all For Trade or none:
 * a partial For Trade count becomes all copies.
 */
export function withoutSplit(h: Holding, splits = perCopySplitsEnabled()): Holding {
  if (splits || h.forTrade === 0 || h.forTrade === h.owned) return h;
  return { ...h, forTrade: h.owned, iso: false, isoNote: null };
}

/** On the ISO, including Owned + ISO pins (their status reads 'owned'). */
export function isOnIso(entry: { iso?: boolean; status?: string } | null | undefined): boolean {
  if (!entry) return false;
  return entry.iso ?? entry.status === 'wanted';
}

/** Copies held (0 for an ISO-only pin). */
export function copiesOf(entry: (Partial<Holding> & { status?: string; quantity?: number }) | null | undefined): number {
  return holdingOf(entry)?.owned ?? 0;
}

/**
 * For Trade copies when only some of the copies are For Trade; undefined when
 * all or none are. For showing "1 of 3 for trade" instead of a plain For Trade.
 */
export function splitForTrade(entry: Parameters<typeof holdingOf>[0]): number | undefined {
  const h = holdingOf(entry);
  return h && h.forTrade > 0 && h.forTrade < h.owned ? h.forTrade : undefined;
}

/** Builds an entry from a holding; status/quantity are derived from it. */
export function entryFromHolding(
  pinId: string,
  h: Holding,
  base?: Partial<CollectionEntry>,
): CollectionEntry {
  return {
    pinId,
    notes: base?.notes ?? '',
    dateAdded: base?.dateAdded ?? new Date().toISOString(),
    owned: h.owned,
    forTrade: h.forTrade,
    iso: h.iso,
    isoNote: h.isoNote ?? null,
    status: legacyStatusOf(h),
    quantity: legacyQuantityOf(h),
  };
}
