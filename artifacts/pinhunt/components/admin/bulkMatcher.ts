/**
 * Bulk Image Matcher: shapes, API helper and the plain-words logic shared by
 * the batch screen (app/admin/bulk-images/[batchId].tsx) and its Check
 * components (#1055). Kept out of the route files so expo-router never treats
 * a route module as a library.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Platform } from 'react-native';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import { openListingUrl } from '@/utils/openListingUrl';

// ── Shapes (from api-server routes/bulk-images.ts) ──────────────────────────

export type Status = 'uploaded' | 'matching' | 'suggested' | 'unmatched' | 'flagged' | 'skipped'
  | 'confirmed' | 'cleaning' | 'cleaned' | 'published' | 'failed';
export type Band = 'confident' | 'possible' | 'uncertain' | 'none';

export interface ListItem {
  id: string;
  status: Status;
  failed_stage: 'match' | 'clean' | 'publish' | null;
  error: string | null;
  original_filename: string | null;
  originalUrl: string | null;
  cleanedUrl: string | null;
  top_confidence: number | null;
  match_band: Band | null;
  matched_pinhunt_id: string | null;
  matchedTitle: string | null;
  topCandidate: { pinhuntId: string; title: string; imageUrl?: string | null } | null;
  match_verified?: boolean;
  pixian_calls: number;
  published_image_url: string | null;
  created_at?: string;
  /** When the current (or last) match started: only meaningful while status is 'matching'. */
  matching_started_at?: string | null;
}

export interface Candidate {
  pinhuntId: string;
  title: string;
  collection: string;
  brand: string;
  edition: string | null;
  characters: string[];
  imageUrl: string | null;
  confidence?: number;
  reasoning?: string;
  releaseYear?: number | null;
  limitedEditionSize?: number | null;
  origin?: string | null;
  /** Listing-first text score (seller imports). */
  score?: number | null;
}
export interface PinAndPopRef { externalId?: string; imageUrl?: string; pageUrl?: string }

/** What an authorised seller's listing said about the photo (seller imports only). */
export interface ListingInfo {
  source: string;
  externalId: string;
  url: string | null;
  title: string | null;
  itemSpecifics: Record<string, string[]>;
  photoPosition: number;
  read: {
    pinName: string | null; characters: string[]; franchise: string | null; year: number | null;
    editionType: string | null; editionSize: number | null; location: string | null; series: string | null; set: string | null;
  };
  check: string | null;
  candidates: Candidate[];
}
export interface ItemDetail {
  item: ListItem & { candidates: Candidate[]; match_verified: boolean; review_notes: string | null };
  pinAndPop: Record<string, PinAndPopRef>;
  listing?: ListingInfo | null;
  /** The photo shows several pins (a set or group shot). */
  multiPin?: boolean;
}
export interface SearchResults {
  results: Candidate[];
  pinAndPop: Record<string, PinAndPopRef>;
  /** Set when the search was a pasted Pin & Pop link. */
  pinAndPopLink?: { id: string; found: boolean; pageUrl: string };
}
/** GET /search?set=… (a page of one set) or ?q=… */
export interface PickList { results: Candidate[]; pinAndPop: Record<string, PinAndPopRef>; total?: number; more?: boolean }
/** GET /items/:id/picks: the batch's sets and picture look-alikes. */
export interface Picks { sets: string[]; lookalikes: Candidate[]; pinAndPop: Record<string, PinAndPopRef>; pictureIndex: boolean }

// ── Small helpers ───────────────────────────────────────────────────────────

/** "2024 · LE 400 · Disney Employee Center": the details that tell series siblings apart. */
export function pinFacts(c: Candidate): string {
  return [c.releaseYear, c.limitedEditionSize ? `LE ${c.limitedEditionSize}` : c.edition, c.origin].filter(Boolean).join(' · ');
}

/** "Set · 2024 · LE 400": the card's second line. */
export function setLine(c: Candidate): string {
  return [c.collection, c.releaseYear, c.limitedEditionSize ? `LE ${c.limitedEditionSize}` : c.edition].filter(Boolean).join(' · ');
}

/** The picture to show for a pin: its catalogue photo, else the admin-only Pin & Pop reference. */
export function pickPicture(c: Candidate, refs: Record<string, PinAndPopRef>): string | null {
  return c.imageUrl ?? refs[c.pinhuntId]?.imageUrl ?? null;
}

/** Open a listing link: new tab on web, the system on native (utils/openListingUrl.ts). */
export const openLink = openListingUrl;

export function useApi() {
  const { session } = useAuth();
  const token = session?.access_token;
  return useCallback(async <T,>(path: string, init?: { method?: string; body?: unknown } & SendOptions): Promise<T> => {
    const body = init?.body !== undefined ? JSON.stringify(init.body) : undefined;
    const method = init?.method ?? 'GET';
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body,
      // Only a held Yes sent as the page or screen closes asks for keepalive (useUndoableAction),
      // so the browser can finish it after the page is gone (bodies over 64 KB can't use it).
      ...(init?.keepalive && method !== 'GET' && (body?.length ?? 0) < 60_000 ? { keepalive: true } : {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error ?? `Request failed (${res.status})`), { status: res.status, data });
    return data as T;
  }, [token]);
}

/** Warm the image cache for photos about to scroll into view (the next page of cards). */
export function prefetchImages(uris: Array<string | null | undefined>) {
  for (const uri of uris) {
    // Data URIs (screenshots, tests) need no fetching.
    if (uri && !uri.startsWith('data:')) Image.prefetch(uri).catch(() => {});
  }
}

// ── The one switch: Check / Problems / All ──────────────────────────────────

export type BatchView = 'check' | 'problems' | 'all';
/** Matched and waiting for a yes: suggested, plus the ones flagged for a second look. */
export const CHECK_STATUSES: Status[] = ['suggested', 'flagged'];
/** Needs fixing: failed steps (too small included), skipped photos, and photos with no match. */
export const PROBLEM_STATUSES: Status[] = ['failed', 'skipped', 'unmatched'];

/**
 * Counts for the header and the switch, all from the same list of photos so
 * "N of M done" and "All M" always agree (the server's summary is worked out
 * from this same list). Photos waiting for Undo are left out of Check and
 * Problems only: they are still in the batch.
 */
export function viewCounts(items: Array<Pick<ListItem, 'id' | 'status'>>, hidden: ReadonlySet<string> = new Set()) {
  let check = 0;
  let problems = 0;
  let done = 0;
  for (const i of items) {
    if (i.status === 'published') done++;
    if (hidden.has(i.id)) continue;
    if (CHECK_STATUSES.includes(i.status)) check++;
    else if (PROBLEM_STATUSES.includes(i.status)) problems++;
  }
  return { check, problems, all: items.length, done };
}

// ── Plain reasons instead of percentages ────────────────────────────────────

export type ReasonTone = 'good' | 'close' | 'muted' | 'warn';
export interface Reason { label: string; tone: ReasonTone }

/**
 * What the picture check said, in words. Only the matcher's own top pick has
 * a picture verdict; a pin the reviewer chose instead says so.
 */
export function pictureReason(
  item: { match_band: Band | null; match_verified?: boolean | null },
  isTop: boolean,
): Reason {
  if (!isTop) return { label: 'Your pick', tone: 'muted' };
  if (item.match_verified === false) return { label: 'Not checked', tone: 'muted' };
  switch (item.match_band) {
    case 'confident': return { label: 'Picture matches', tone: 'good' };
    case 'possible': return { label: 'Picture: close', tone: 'close' };
    case 'uncertain': return { label: 'Picture: unsure', tone: 'warn' };
    default: return { label: 'Not checked', tone: 'muted' };
  }
}

/** The listing facts this pin disagrees with (LE size, year), as the listing states them. */
function listingFacts(listing: ListingInfo) {
  return { le: listing.read.editionSize ?? null, year: listing.read.year ?? null };
}

/**
 * Does this pin fit what the seller's listing said? Its best catalogue match,
 * or (when it has none) every fact it states (LE size, year) is the pin's.
 */
export function fitsListing(c: Candidate, listing: ListingInfo | null | undefined): boolean {
  if (!listing) return false;
  const best = listing.candidates[0]?.pinhuntId;
  if (best) return best === c.pinhuntId;
  const { le, year } = listingFacts(listing);
  if (le == null && year == null) return false;
  return (le == null || le === c.limitedEditionSize) && (year == null || year === c.releaseYear);
}

/**
 * The listing chip: "Listing agrees" when the pin is what the listing points
 * to; otherwise what the listing says ("Listing says LE 300, 2019"). Null
 * when there's no listing, or it says nothing to compare.
 */
export function listingReason(c: Candidate | undefined, listing: ListingInfo | null | undefined): Reason | null {
  if (!c || !listing) return null;
  if (fitsListing(c, listing)) return { label: 'Listing agrees', tone: 'good' };
  const { le, year } = listingFacts(listing);
  const differs = (le != null && le !== c.limitedEditionSize) || (year != null && year !== c.releaseYear);
  if (differs) {
    return { label: `Listing says ${[le != null ? `LE ${le}` : null, year].filter((x) => x != null).join(', ')}`, tone: 'warn' };
  }
  const named = listing.read.pinName ?? listing.candidates[0]?.title ?? null;
  if (listing.candidates.length && named) return { label: `Listing says “${named}”`, tone: 'warn' };
  return null;
}

// ── Undo instead of confirm pop-ups ─────────────────────────────────────────

/** How long "N confirmed · Undo" stays. */
export const UNDO_MS = 6_000;

/** How a held answer is sent: with keepalive only when it goes out as the page or screen closes. */
export interface SendOptions { keepalive?: boolean }
const ON_EXIT: SendOptions = { keepalive: true };

export interface UndoableAction {
  /** Photos that leave the list at once (and come back on Undo). */
  ids: string[];
  /** "N confirmed". */
  count: number;
  /**
   * Sends the answer. With `revert` it is sent straight away; without it, it is
   * held until the bar goes, the next answer is given, or the screen closes.
   */
  run: (send: SendOptions) => Promise<void>;
  /**
   * Takes the answer back on the server (POST …/unconfirm). Undo waits for `run`
   * to finish first, then calls this. Leave it out only for answers the server
   * can't take back (a draft's "Yes, this" deletes the draft pin). Resolves to a
   * sentence for anything it couldn't take back (shown where the bar was), or null.
   */
  revert?: () => Promise<string | null | void>;
  /** Puts back anything the caller changed locally (photos in `ids` come back by themselves). */
  undo?: () => void;
}

type Entry = { action: UndoableAction; timer: ReturnType<typeof setTimeout>; sent?: Promise<void>; undoing: boolean };

/**
 * "N confirmed · Undo" for UNDO_MS. A Yes the server can take back (`revert`)
 * is sent at once, so closing the app never loses it, and Undo calls the
 * server's unconfirm. One it can't is held back until the bar goes, and Undo
 * simply never sends it; it is still sent on the next answer and when the
 * screen goes away (or the web page is closed).
 * Photos stay hidden until their answer (or its undo) is saved.
 */
export function useUndoableAction(delay = UNDO_MS) {
  const [pending, setPending] = useState<UndoableAction | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  /** Why an Undo didn't (fully) work, until the next answer or it's dismissed. */
  const [notice, setNotice] = useState<string | null>(null);
  const current = useRef<Entry | null>(null);

  const release = useCallback((ids: string[]) => {
    if (!ids.length) return;
    setHidden((s) => {
      const n = new Set(s);
      ids.forEach((id) => n.delete(id));
      return n;
    });
  }, []);

  const commit = useCallback((send: SendOptions = {}) => {
    const cur = current.current;
    if (!cur) return;
    current.current = null;
    clearTimeout(cur.timer);
    setPending(null);
    if (cur.sent) return; // already sent; its photos come back when it finishes
    void cur.action.run(send).catch(() => {}).finally(() => release(cur.action.ids));
  }, [release]);

  const start = useCallback((action: UndoableAction) => {
    commit();
    setNotice(null);
    if (action.ids.length) setHidden((s) => new Set([...s, ...action.ids]));
    const entry: Entry = { action, timer: setTimeout(() => commit(), delay), undoing: false };
    if (action.revert) {
      entry.sent = action.run({}).catch(() => {}).finally(() => { if (!entry.undoing) release(action.ids); });
    }
    current.current = entry;
    setPending(action);
  }, [commit, delay, release]);

  const undo = useCallback(() => {
    const cur = current.current;
    if (!cur) return;
    current.current = null;
    clearTimeout(cur.timer);
    setPending(null);
    const { action } = cur;
    if (!action.revert) {
      release(action.ids);
      action.undo?.();
      return;
    }
    cur.undoing = true;
    void (async () => {
      await cur.sent;
      try {
        const left = await action.revert!();
        if (left) setNotice(left);
        action.undo?.();
      } catch (e) {
        setNotice(`Couldn't undo (${e instanceof Error ? e.message : 'failed'}). The Yes was kept.`);
      } finally {
        release(action.ids);
      }
    })();
  }, [release]);

  // Leaving the screen sends what's held; so does closing the web page.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return () => commit(ON_EXIT);
    const onUnload = () => commit(ON_EXIT);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      commit(ON_EXIT);
    };
  }, [commit]);

  const clearNotice = useCallback(() => setNotice(null), []);
  return { pending, hidden, start, undo, commit, notice, clearNotice };
}

export interface UnconfirmAnswer {
  undone: Array<{ id: string; status: 'suggested' | 'unmatched' }>;
  unchanged: string[];
  refused: Array<{ id: string; status: string | null }>;
}

/**
 * Take back a Yes on the server (#1067). The photos it put back are patched to
 * their new status; returns a sentence for any it couldn't (already published),
 * or null.
 */
export async function unconfirmPhotos(
  api: ReturnType<typeof useApi>,
  batchId: string,
  ids: string[],
  patchItem: (id: string, p: Partial<ListItem>) => void,
): Promise<string | null> {
  const out = await api<UnconfirmAnswer>(`/admin/bulk-images/batches/${encodeURIComponent(batchId)}/unconfirm`, {
    method: 'POST', body: { itemIds: ids },
  });
  (out.undone ?? []).forEach((u) => patchItem(u.id, { status: u.status, matched_pinhunt_id: null, matchedTitle: null }));
  const refused = out.refused ?? [];
  if (!refused.length) return null;
  const published = refused.filter((r) => r.status === 'published').length;
  return published === refused.length
    ? `${published === 1 ? '1 photo was' : `${published} photos were`} already published, so ${published === 1 ? 'it stays' : 'they stay'}. Take it down from Live photos if needed.`
    : `${refused.length === 1 ? '1 photo' : `${refused.length} photos`} couldn't be undone.`;
}
export type UndoState = ReturnType<typeof useUndoableAction>;

/**
 * Send one request per photo, a few at a time so the server isn't flooded.
 * `one` handles its own failures.
 */
export async function eachLimited<T>(list: T[], limit: number, one: (x: T) => Promise<void>): Promise<void> {
  const rest = [...list];
  await Promise.all(Array.from({ length: Math.min(limit, rest.length) }, async () => {
    while (rest.length) await one(rest.shift()!);
  }));
}

/** What "Stop matching" did, in words (the batch screen's Matching panel). */
export const stopMatchingNote = (n: number): string =>
  n === 0
    ? 'Nothing was waiting to be matched.'
    : `Stopped: ${n} photo${n === 1 ? '' : 's'} won't be matched, so no more AI calls. ${n === 1 ? "It's" : "They're"} under Problems.`;
