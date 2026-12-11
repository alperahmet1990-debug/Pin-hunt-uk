import type { CollectionStatus } from './pin';

export interface CollectionEntry {
  pinId: string;
  /**
   * Legacy single status, derived from the holding below (utils/holding.ts
   * legacyStatusOf). An Owned + ISO pin reads 'owned': use `iso` for ISO.
   */
  status: CollectionStatus;
  /** Legacy copy count: max(1, owned). */
  quantity: number;
  notes: string;
  dateAdded: string;
  /**
   * Per-copy holding (#1098). CollectionContext always fills these; they are
   * optional only so older cached data, fixtures and tests still type-check.
   * Read them through holdingOf(entry).
   */
  owned?: number;
  forTrade?: number;
  iso?: boolean;
  isoNote?: string | null;
}

export type CollectionMap = Record<string, CollectionEntry>;
