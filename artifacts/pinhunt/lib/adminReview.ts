/**
 * Admin Review hub (#927): the API types from #925 and, per lane, what the
 * three card buttons do. Every action calls the route or repository method
 * that lane's own admin screen already uses; nothing new on the server.
 *
 * Buttons, left to right: Reject · middle · Approve. The middle one is
 * "Different pin" where the source lets an admin change the match (seller
 * photos, board photos); elsewhere it opens that item's full screen.
 */
import type { Href } from 'expo-router';
import type { IUserPinRepository } from '@workspace/pin-repository';
import { API_BASE } from '@/lib/apiBase';

export type LaneKey =
  | 'reported_content'
  | 'trade_problems'
  | 'seller_matches'
  | 'contributed_photos'
  | 'board_photos'
  | 'pin_submissions'
  | 'catalogue_validation';

export interface ReviewPin { pinhuntId: string; title: string | null; imageUrl: string | null }

export interface Suggestion { pinhuntId: string; title: string | null; imageUrl: string | null; confidence: number | null; collection?: string | null }

export interface ReviewItem {
  lane: LaneKey;
  id: string;
  createdAt: string | null;
  title: string;
  theirImageUrl: string | null;
  pin: ReviewPin | null;
  confidence: number | null;
  source: string;
  context: Record<string, unknown> & { suggestions?: Suggestion[] };
}

export interface LaneSummary { key: LaneKey; label: string; count: number | null }
export interface Summary { lanes: LaneSummary[]; total: number }
export interface LanePage { lane: LaneKey; label: string; items: ReviewItem[]; total: number; nextCursor: string | null }

export interface ActionContext {
  token: string;
  repo: IUserPinRepository | null;
  /** Reject reason the admin picked, if any. */
  reason?: string;
  /** For "Different pin": the pin they chose. */
  pinhuntId?: string;
}

export interface ButtonSpec {
  label: string;
  /** Missing = the button is shown disabled, with `hint` read out. */
  run?: (item: ReviewItem, ctx: ActionContext) => Promise<void>;
  hint?: string;
}

export interface LaneSpec {
  /** Card heading: "Seller photo 4 of 17". */
  noun: string;
  /** Subtitle on the lane list. */
  blurb: string;
  /** Urgent lanes get a strong count pill. */
  urgent: boolean;
  approve: ButtonSpec;
  reject: ButtonSpec & { reasons: string[] };
  /** "Different pin" (a picker) or a link to the item's own screen. */
  middle: { kind: 'different_pin'; run: (item: ReviewItem, ctx: ActionContext) => Promise<void> } | { kind: 'open'; label: string; href: (item: ReviewItem) => Href };
}

export class ReviewActionError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

/** One URL path segment from a server-supplied id, so an odd id can't change the path. */
export const seg = (v: unknown): string => encodeURIComponent(String(v ?? ''));

/** A request that hasn't answered by then fails, so a held decision comes back with a reason. */
export const CALL_TIMEOUT_MS = 15_000;

async function call(token: string, method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CALL_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });
  } catch (e) {
    if (controller.signal.aborted) throw new ReviewActionError('The server took too long to answer.', 'timeout');
    throw e;
  } finally {
    clearTimeout(timer);
  }
  let data: any = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw new ReviewActionError(data?.error ?? `Request failed (${res.status}).`, data?.code);
  return data;
}

/** Debounce before the Different pin search runs while typing. */
export const PICK_SEARCH_DELAY_MS = 350;

/** What the Bulk Image Matcher's search found (#927: Different pin reuses its picker search). */
export interface PinPick {
  pins: Suggestion[];
  /** Set when the search was a pasted Pin & Pop link. */
  pinAndPopLink?: { id: string; found: boolean; pageUrl: string };
}

/** The Bulk Image Matcher's catalogue search: names, sets, characters, an exact PHUK id or a pasted Pin & Pop link. */
export async function searchCatalogue(token: string, q: string): Promise<PinPick> {
  const data = await call(token, 'GET', `/admin/bulk-images/search?q=${encodeURIComponent(q.trim())}`);
  const refs: Record<string, { imageUrl?: string }> = data?.pinAndPop && typeof data.pinAndPop === 'object' ? data.pinAndPop : {};
  const rows: any[] = Array.isArray(data?.results) ? data.results : [];
  const link = data?.pinAndPopLink;
  return {
    pins: rows.filter((r) => typeof r?.pinhuntId === 'string').map((r) => ({
      pinhuntId: r.pinhuntId,
      title: typeof r.title === 'string' ? r.title : null,
      imageUrl: r.imageUrl ?? refs[r.pinhuntId]?.imageUrl ?? null,
      confidence: null,
      collection: typeof r.collection === 'string' ? r.collection : null,
    })),
    ...(link && typeof link.id === 'string' ? { pinAndPopLink: { id: link.id, found: !!link.found, pageUrl: String(link.pageUrl ?? '') } } : {}),
  };
}

/** A timeout means the server may still have done it, so the copy must not say it didn't. */
export function failureNote(label: string, e: unknown, after: string): string {
  if (e instanceof ReviewActionError && e.code === 'timeout') {
    return `No answer from the server for "${label.toLowerCase()}". It may have gone through, so check before trying again.`;
  }
  const why = e instanceof Error ? e.message : 'Something went wrong.';
  return `Couldn't ${label.toLowerCase()}: ${why} ${after}`;
}

/** A seller photo sent back to be matched since the list loaded (server code "rematching"). */
export const isRematching = (e: unknown): boolean => e instanceof ReviewActionError && e.code === 'rematching';

export const REMATCHING_NOTE = 'That photo is being matched again after an earlier approval in its batch, so it was skipped for now. It comes back with fresh suggestions in a minute or two.';

export const fetchSummary = (token: string): Promise<Summary> => call(token, 'GET', '/admin/review/summary');

export const fetchLane = (token: string, lane: LaneKey, cursor?: string | null): Promise<LanePage> =>
  call(token, 'GET', `/admin/review/${lane}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);

function needRepo(repo: IUserPinRepository | null): IUserPinRepository {
  if (!repo) throw new ReviewActionError('Not connected. Try again.');
  return repo;
}

const ctxStr = (item: ReviewItem, key: string): string => {
  const v = item.context[key];
  if (typeof v !== 'string' || !v) throw new ReviewActionError('This card is missing a detail. Open it in its own screen.');
  return v;
};

const REPORT_KINDS = ['post', 'comment', 'message', 'user'] as const;
type ReportKind = (typeof REPORT_KINDS)[number];
/** The report's kind, only if it is one we know (null otherwise). */
const kindOf = (item: ReviewItem): ReportKind | null => {
  const k = item.context.kind;
  return (REPORT_KINDS as readonly unknown[]).includes(k) ? (k as ReportKind) : null;
};
/** For actions: an unknown kind is handled in Community, never guessed. */
const reportKind = (item: ReviewItem): ReportKind => {
  const k = kindOf(item);
  if (!k) throw new ReviewActionError('Open it in Community to deal with this report.');
  return k;
};

export const LANE_SPECS: Record<LaneKey, LaneSpec> = {
  reported_content: {
    noun: 'Report',
    blurb: 'Safety first',
    urgent: true,
    approve: {
      label: 'Keep',
      run: async (item, { repo }) => {
        const r = needRepo(repo);
        const kind = reportKind(item);
        if (kind === 'post') return r.dismissPostReports(ctxStr(item, 'postId'));
        if (kind === 'message' || kind === 'user') return r.dismissUserReport(ctxStr(item, 'reportId'));
        throw new ReviewActionError('Comment reports are kept or removed in Community.');
      },
    },
    reject: {
      label: 'Remove',
      reasons: ['Spam', 'Abusive', 'Scam', 'Not pin related'],
      run: async (item, { token, repo, reason }) => {
        const kind = reportKind(item);
        if (kind === 'post') return needRepo(repo).deleteCommunityPost(ctxStr(item, 'postId'));
        if (kind === 'comment') return needRepo(repo).deletePostComment(ctxStr(item, 'commentId'));
        if (kind === 'message') {
          await call(token, 'POST', `/admin/messages/${seg(ctxStr(item, 'messageId'))}/remove`, { reason: reason ?? 'Removed after a report' });
          return;
        }
        throw new ReviewActionError('Collector reports are handled in Community.');
      },
    },
    middle: { kind: 'open', label: 'Open', href: () => '/admin/community-moderation' as Href },
  },

  trade_problems: {
    noun: 'Trade problem',
    blurb: 'Reported by collectors',
    urgent: true,
    approve: {
      label: 'Completed',
      run: (item, { repo, reason }) => needRepo(repo).resolveTradeProblem(item.id, 'completed', reason),
    },
    reject: {
      label: 'Cancel trade',
      reasons: ['Never sent', 'Lost in post', 'Both agreed'],
      run: (item, { repo, reason }) => needRepo(repo).resolveTradeProblem(item.id, 'cancelled', reason),
    },
    middle: { kind: 'open', label: 'Open', href: () => '/admin/trade-problems' as Href },
  },

  seller_matches: {
    noun: 'Seller photo',
    blurb: 'eBay sellers, pins without a photo',
    urgent: false,
    approve: {
      label: 'Approve',
      run: async (item, { token }) => {
        if (!item.pin) throw new ReviewActionError('No match yet: use Different pin.');
        await call(token, 'POST', `/admin/bulk-images/items/${seg(item.id)}/confirm`, { pinhuntId: item.pin.pinhuntId });
      },
    },
    reject: {
      label: 'Reject',
      reasons: [],
      run: async (item, { token }) => { await call(token, 'POST', `/admin/bulk-images/items/${seg(item.id)}/skip`); },
    },
    middle: {
      kind: 'different_pin',
      run: async (item, { token, pinhuntId }) => {
        if (!pinhuntId) throw new ReviewActionError('Choose a pin first.');
        const suggested = (item.context.suggestions ?? []).some((s) => s.pinhuntId === pinhuntId);
        await call(token, 'POST', `/admin/bulk-images/items/${seg(item.id)}/confirm`, { pinhuntId, ...(suggested ? {} : { method: 'manual_search' }) });
      },
    },
  },

  contributed_photos: {
    noun: 'Contributed photo',
    blurb: 'From collectors',
    urgent: false,
    approve: {
      label: 'Approve',
      // seenImageUrl: only replace the photo this card showed; a newer one
      // comes back as 409 has_image and is confirmed in Contributed Photos.
      run: async (item, { token }) => {
        await call(token, 'POST', `/admin/pin-images/${seg(item.id)}/approve`, { seenImageUrl: item.pin?.imageUrl ?? null });
      },
    },
    reject: {
      label: 'Reject',
      reasons: ['Blurry', 'Wrong pin', 'Not their photo', 'Background too busy'],
      run: async (item, { token, reason }) => {
        await call(token, 'POST', `/admin/pin-images/${seg(item.id)}/reject`, reason ? { reviewerNotes: reason } : {});
      },
    },
    middle: { kind: 'open', label: 'Open', href: () => '/admin/contributed-images' as Href },
  },

  board_photos: {
    noun: 'Board photo',
    blurb: 'From board scans',
    urgent: false,
    approve: {
      label: 'Approve',
      // A cleaned photo with public display allowed is published; otherwise
      // the match is confirmed and the photo waits for clean-up.
      run: async (item, { token }) => {
        if (!item.pin) throw new ReviewActionError('No match yet: use Different pin.');
        const scan = ctxStr(item, 'boardScanId');
        if (item.context.cleaned === true && item.context.publicDisplayAllowed === true) {
          await call(token, 'POST', `/admin/board-scans/${seg(scan)}/items/${seg(item.id)}/approve`, { pinId: item.pin.pinhuntId });
        } else {
          await call(token, 'PATCH', `/admin/board-scans/${seg(scan)}/items/${seg(item.id)}`, { action: 'set_pin', pinId: item.pin.pinhuntId });
        }
      },
    },
    reject: {
      label: 'Reject',
      reasons: [],
      run: async (item, { token }) => {
        await call(token, 'PATCH', `/admin/board-scans/${seg(ctxStr(item, 'boardScanId'))}/items/${seg(item.id)}`, { action: 'exclude' });
      },
    },
    middle: {
      kind: 'different_pin',
      run: async (item, { token, pinhuntId }) => {
        if (!pinhuntId) throw new ReviewActionError('Choose a pin first.');
        await call(token, 'PATCH', `/admin/board-scans/${seg(ctxStr(item, 'boardScanId'))}/items/${seg(item.id)}`, { action: 'set_pin', pinId: pinhuntId });
      },
    },
  },

  pin_submissions: {
    noun: 'Submission',
    blurb: 'New pins to add',
    urgent: false,
    approve: {
      label: 'Approve',
      hint: 'Adding a pin needs the full review screen: use Open.',
    },
    reject: {
      label: 'Reject',
      reasons: ['Already in the catalogue', 'Not a Disney pin', 'Photo unclear', 'Fake or counterfeit'],
      run: async (item, { repo, reason }) => {
        await needRepo(repo).reviewPinSubmission(item.id, { status: 'rejected', reviewerNotes: reason ?? 'Not added to the catalogue' });
      },
    },
    middle: { kind: 'open', label: 'Open', href: (item) => ({ pathname: '/admin/review/[id]', params: { id: item.id } }) as unknown as Href },
  },

  catalogue_validation: {
    noun: 'Catalogue suggestion',
    blurb: 'From eBay checks',
    urgent: false,
    approve: {
      label: 'Approve',
      run: async (item, { token }) => { await call(token, 'POST', `/catalogue/validation/results/${seg(item.id)}/decision`, { action: 'approve' }); },
    },
    reject: {
      label: 'Reject',
      reasons: ['Wrong listing', 'Details already right'],
      run: async (item, { token, reason }) => {
        await call(token, 'POST', `/catalogue/validation/results/${seg(item.id)}/decision`, { action: 'reject', ...(reason ? { reason } : {}) });
      },
    },
    middle: { kind: 'open', label: 'Open', href: () => '/admin/catalogue-validation' as Href },
  },
};

/**
 * #929: a photo a collector sent from their own board scan. It's in Board
 * photos (shown with their board) but is a contributed photo: the buttons are
 * Contributed photos' ones (a wrong match is rejected as "Wrong pin"), and
 * "Open" goes to Contributed Photos. A collector's board is never edited here.
 */
export const isCollectorBoardPhoto = (item: ReviewItem): boolean =>
  item.lane === 'board_photos' && item.context.kind === 'collector_sent';

const COLLECTOR_BOARD_PHOTO: LaneSpec = { ...LANE_SPECS.contributed_photos, noun: 'Board photo', blurb: 'From board scans' };

/** The buttons for this card: its lane's, or Contributed photos' for a collector's board photo. */
export function specFor(item: ReviewItem): LaneSpec {
  return isCollectorBoardPhoto(item) ? COLLECTOR_BOARD_PHOTO : LANE_SPECS[item.lane];
}

/** Whether Approve works for this card (comment reports and submissions don't). */
export function approveFor(item: ReviewItem): ButtonSpec {
  const spec = specFor(item).approve;
  if (item.lane === 'reported_content' && !kindOf(item)) {
    return { label: spec.label, hint: 'Open it in Community to deal with this report.' };
  }
  if (item.lane === 'reported_content' && kindOf(item) === 'comment') {
    return { label: spec.label, hint: 'Comment reports are kept or removed in Community.' };
  }
  if ((item.lane === 'seller_matches' || item.lane === 'board_photos') && !item.pin) {
    return { label: spec.label, hint: 'No match yet: use Different pin.' };
  }
  return spec;
}

/** Whether Reject works for this card (collector reports go to Community). */
export function rejectFor(item: ReviewItem): LaneSpec['reject'] {
  const spec = specFor(item).reject;
  if (item.lane === 'reported_content' && !kindOf(item)) {
    return { ...spec, run: undefined, hint: 'Open it in Community to deal with this report.' };
  }
  if (item.lane === 'reported_content' && kindOf(item) === 'user') {
    return { ...spec, run: undefined, hint: 'Collector reports are handled in Community.' };
  }
  return spec;
}

/** One line under the card title: confidence, photo state and source. */
export function cardFacts(item: ReviewItem): string {
  const bits: string[] = [];
  if (item.confidence !== null) bits.push(`Matched ${Math.round(item.confidence * 100)}%`);
  if (item.context.verified === true) bits.push('picture-checked');
  if (item.pin && !item.pin.imageUrl) bits.push('no photo yet');
  if (item.lane === 'reported_content') {
    const n = Number(item.context.reportCount ?? 1);
    bits.push(`${n} report${n === 1 ? '' : 's'}`);
    const raw = item.context.reasons;
    const reasons = Array.isArray(raw) ? raw.filter((r): r is string => typeof r === 'string') : [];
    if (reasons.length) bits.push(reasons.join(', '));
  }
  if (item.lane === 'trade_problems' && typeof item.context.reason === 'string') bits.push(item.context.reason);
  bits.push(item.source);
  return bits.join(' · ');
}

export const UNDO_MS = 5000;

// ─── #928: approve confident matches as a batch ─────────────────────────────

export const BATCH_LANES: readonly LaneKey[] = ['seller_matches', 'board_photos'];

export const fetchConfident = (token: string, lane: LaneKey): Promise<{ items: ReviewItem[] }> =>
  call(token, 'GET', `/admin/review/${seg(lane)}/confident`);

export interface BatchResult { approved: number; left: number; problems: string[] }

/**
 * Approve the cards the admin kept in the grid (excluded ones aren't sent,
 * so they stay in the queue). Seller photos go through the matcher's own
 * "Confirm all confident" per batch; board photos are published one by one
 * with the board's approve route. The server re-checks every item.
 */
/** A timeout may still have gone through, so it must not read as a refusal. */
function problemNote(e: unknown, fallback: string): string {
  if (e instanceof ReviewActionError && e.code === 'timeout') return 'No answer from the server. It may have gone through: check before trying again.';
  return e instanceof Error ? e.message : fallback;
}

export async function approveBatch(token: string, items: ReviewItem[]): Promise<BatchResult> {
  const out: BatchResult = { approved: 0, left: 0, problems: [] };
  const seller = items.filter((i) => i.lane === 'seller_matches');
  const byBatch = new Map<string, string[]>();
  for (const i of seller) {
    const b = String(i.context.batchId ?? '');
    if (!b) { out.left++; continue; }
    byBatch.set(b, [...(byBatch.get(b) ?? []), i.id]);
  }
  for (const [batchId, itemIds] of byBatch) {
    try {
      const r = await call(token, 'POST', `/admin/bulk-images/batches/${seg(batchId)}/confirm-confident`, { itemIds });
      out.approved += Number(r?.confirmed ?? 0);
      out.left += Number(r?.left ?? 0);
    } catch (e) {
      out.left += itemIds.length;
      out.problems.push(problemNote(e, 'A batch could not be confirmed.'));
    }
  }
  for (const i of items.filter((x) => x.lane === 'board_photos')) {
    const scan = typeof i.context.boardScanId === 'string' ? i.context.boardScanId : '';
    if (!scan || !i.pin?.pinhuntId) { out.left++; continue; }
    try {
      await call(token, 'POST', `/admin/board-scans/${seg(scan)}/items/${seg(i.id)}/approve`, { pinId: i.pin.pinhuntId });
      out.approved++;
    } catch (e) {
      out.left++;
      out.problems.push(`${i.title}: ${problemNote(e, 'not published')}`);
    }
  }
  return out;
}
