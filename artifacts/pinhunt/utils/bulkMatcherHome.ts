/**
 * Bulk Image Matcher home (app/admin/bulk-images/index.tsx) and Live photos
 * (app/admin/bulk-images/live.tsx): the numbers they show, worked out from
 * what the endpoints return. The Published / "All N" total is the `total` on
 * the first page of GET /admin/bulk-images/published?filter=all
 * (fetchPublishedTotal in components/admin/live/PublishedPhotosPanel.tsx).
 *
 * A batch summary comes from GET /admin/bulk-images/batches
 * (routes/bulk-images.ts `summarise`): grouped totals plus `counts` per
 * photo status.
 *
 *   to check   matched, flagged or no-match photos waiting for a decision
 *              (awaitingReview: suggested + flagged + unmatched)
 *   problems   failed steps (counts.failed). Skipped photos were a decision,
 *              so they don't "need you" and count as done in the bar.
 *   working    queued or matching, confirmed or cleaning, cleaned and ready
 *              to publish
 *   done       published, plus skipped
 */

export interface BatchSummary {
  total: number;
  awaitingMatching: number;
  awaitingReview: number;
  awaitingPublish: number;
  published: number;
  problems: number;
  counts?: Partial<Record<string, number>>;
}

export interface BatchLike {
  id: string;
  summary: BatchSummary;
}

export interface BatchProgress {
  total: number;
  toCheck: number;
  problems: number;
  needsYou: number;
  matching: number;
  readyToPublish: number;
  /** Bar segments, in order. They add up to `total` (never more). */
  done: number;
  working: number;
}

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

export function batchProgress(s: BatchSummary): BatchProgress {
  const total = n(s.total);
  const toCheck = n(s.awaitingReview);
  const c = s.counts;
  // Without per-status counts (an older server), fall back to the grouped
  // problems number, which also holds skipped and no-match photos.
  const problems = c ? n(c.failed) : n(s.problems);
  const skipped = c ? n(c.skipped) : 0;
  const done = Math.min(total, n(s.published) + skipped);
  const working = Math.max(0, total - done - toCheck - problems);
  return {
    total,
    toCheck,
    problems,
    needsYou: toCheck + problems,
    matching: n(s.awaitingMatching),
    readyToPublish: n(s.awaitingPublish),
    done,
    working,
  };
}

export interface NeedsYou {
  photos: number;
  toCheck: number;
  problems: number;
  /** Batches with at least one photo that needs you. */
  batches: number;
  /** Photos still queued or matching across every batch. */
  stillMatching: number;
  /** The batch with the most to do ("Start checking"), or null. */
  firstBatchId: string | null;
}

export function needsYou(batches: BatchLike[]): NeedsYou {
  let toCheck = 0;
  let problems = 0;
  let count = 0;
  let stillMatching = 0;
  let best: { id: string; n: number } | null = null;
  for (const b of batches) {
    const p = batchProgress(b.summary);
    toCheck += p.toCheck;
    problems += p.problems;
    stillMatching += p.matching;
    if (p.needsYou > 0) {
      count++;
      if (!best || p.needsYou > best.n) best = { id: b.id, n: p.needsYou };
    }
  }
  return { photos: toCheck + problems, toCheck, problems, batches: count, stillMatching, firstBatchId: best?.id ?? null };
}

export const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

// ── Live photos ──────────────────────────────────────────────────────────────

export type LiveView = 'pins' | 'seller';
export type LiveFilter = 'today' | 'ebay' | 'fix' | 'all';
export const LIVE_FILTERS: LiveFilter[] = ['today', 'ebay', 'fix', 'all'];

export const LIVE_FILTER_LABEL: Record<LiveFilter, string> = {
  today: 'Today',
  ebay: 'eBay, to check',
  fix: 'Needs fixing',
  all: 'All',
};

/** One line under the chips: what the active filter shows. */
export const LIVE_FILTER_HINT: Record<LiveFilter, string> = {
  today: 'Every pin photo that went live today (UK time), from every route. Read only.',
  ebay: 'Seller photos and new pins from eBay listings: keep what’s right, remove what isn’t.',
  fix: 'Live photos the audit flagged: a card or stand in frame, a wide crop, or a pin too small.',
  all: 'Every seller photo on a pin page, newest first, to find the rest by eye.',
};

export const SELLER_PULL_HINT =
  'Every photo the seller pipeline pulled, and where it got to. Read only. The full pull is on staging; production only has the photos that were promoted.';

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The view and filter from the route's params; unknown values fall back to On pin pages · Today. */
export function liveParams(params: { view?: string | string[]; filter?: string | string[] }): { view: LiveView; filter: LiveFilter } {
  const view = first(params.view) === 'seller' ? 'seller' : 'pins';
  const f = first(params.filter);
  const filter = (LIVE_FILTERS as string[]).includes(f ?? '') ? (f as LiveFilter) : 'today';
  return { view, filter };
}

/** Where each old screen's address now lands. */
export const OLD_ROUTE_TARGET = {
  'published-today': '/admin/bulk-images/live?filter=today',
  review: '/admin/bulk-images/live?filter=ebay',
  published: '/admin/bulk-images/live?filter=fix',
  'seller-photos': '/admin/bulk-images/live?view=seller',
} as const;
