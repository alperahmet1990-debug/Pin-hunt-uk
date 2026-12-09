/**
 * Collector board scans (#924): the app side of POST /scan/board,
 * GET /scan/board/:id and "Send this photo" (server: #923,
 * routes/collector-board-scans.ts).
 *
 * The server does the detecting and matching; this file only talks to it and
 * sorts its pins into the three groups of the results screen (#922):
 *   Matched          a confident, picture-checked match with a catalogue photo
 *   Needs a photo    a confident, picture-checked match with no catalogue photo:
 *                    the collector's crop can be sent in for review
 *   Not sure         everything else: up to 3 guesses, or none
 * Pins still being matched are counted for the progress bar, not grouped.
 */
import { API_BASE } from '@/lib/apiBase';
import { SCAN_NETWORK_MESSAGE } from './identifyPin';

/** Longest edge sent for a board: big enough that each pin's crop stays usable. */
export const BOARD_MAX_EDGE = 4000;
/** A confident match: at or above this, and checked against the catalogue photo. */
export const BOARD_MATCH_MIN_CONFIDENCE = 70;
/** Guesses shown for a pin we're not sure about. */
export const NOT_SURE_GUESSES = 3;
/** How often the results screen asks for news while the board is processing. */
export const BOARD_POLL_MS = 2500;
const REQUEST_TIMEOUT_MS = 120_000;

export type BoardStatus = 'queued' | 'detecting' | 'matching' | 'cleaning' | 'done' | 'failed';
export type PinMatchStatus = 'pending' | 'suggested' | 'unmatched' | 'failed';

export interface BoardCandidate {
  pinId: string;
  title: string;
  collection: string | null;
  confidence: number;
  checkedAgainstPhoto: boolean;
  imageUrl: string | null;
}

export interface BoardPin {
  id: string;
  position: number;
  cropUrl: string | null;
  matchStatus: PinMatchStatus;
  note: string | null;
  candidates: BoardCandidate[];
  sent: boolean;
}

export interface Board {
  id: string;
  status: BoardStatus;
  processing: boolean;
  error: string | null;
  createdAt: string;
  imageUrl: string | null;
  pinCount: number;
  pinLimitReached: boolean;
  maxPins: number;
  costLimitReached: boolean;
  deleteAfter: string;
}

export interface BoardView {
  board: Board;
  pins: BoardPin[];
}

/** What a collector confirms about the photo before it is sent (all three required). */
export interface BoardPhotoPermission {
  ownPhoto: true;
  processing: true;
  notThirdPartyCatalogue: true;
}

export class BoardScanError extends Error {
  constructor(message: string, public status: number, public code?: string) {
    super(message);
  }
}

// ── Grouping ────────────────────────────────────────────────────────────────

export interface MatchedPin { pin: BoardPin; match: BoardCandidate }
export interface NotSurePin { pin: BoardPin; guesses: BoardCandidate[] }

export interface BoardGroups {
  matched: MatchedPin[];
  needsPhoto: MatchedPin[];
  notSure: NotSurePin[];
  /** Pins still waiting to be matched. */
  pending: number;
}

/** The match a collector can add without choosing: confident and checked against the catalogue photo. */
export function confidentMatch(pin: BoardPin): BoardCandidate | null {
  if (pin.matchStatus !== 'suggested') return null;
  const top = pin.candidates[0];
  if (!top || !top.checkedAgainstPhoto || top.confidence < BOARD_MATCH_MIN_CONFIDENCE) return null;
  return top;
}

/**
 * Sort a board's pins into the three result groups. `chosen` holds the
 * guesses a collector picked for "Not sure" pins (board pin id → candidate
 * pinId); a picked pin moves to Matched or Needs a photo like a confident one.
 */
export function groupBoardPins(pins: BoardPin[], chosen: Record<string, string> = {}): BoardGroups {
  const groups: BoardGroups = { matched: [], needsPhoto: [], notSure: [], pending: 0 };
  for (const pin of [...pins].sort((a, b) => a.position - b.position)) {
    if (pin.matchStatus === 'pending') {
      groups.pending += 1;
      continue;
    }
    const picked = chosen[pin.id] ? pin.candidates.find((c) => c.pinId === chosen[pin.id]) ?? null : null;
    const match = picked ?? confidentMatch(pin);
    if (match) {
      (match.imageUrl ? groups.matched : groups.needsPhoto).push({ pin, match });
    } else {
      groups.notSure.push({ pin, guesses: pin.matchStatus === 'suggested' ? pin.candidates.slice(0, NOT_SURE_GUESSES) : [] });
    }
  }
  return groups;
}

/** Share of the board's pins that have been matched (0–1); 0 before any pin is found. */
export function boardProgress(view: BoardView | null): { found: number; checked: number; fraction: number } {
  const found = view?.pins.length ?? 0;
  const checked = view ? view.pins.filter((p) => p.matchStatus !== 'pending').length : 0;
  return { found, checked, fraction: found ? checked / found : 0 };
}

/** Still working on the server: poll again. */
export function boardStillProcessing(view: BoardView): boolean {
  const { status } = view.board;
  return view.board.processing || status === 'queued' || status === 'detecting' || status === 'matching';
}

// ── Requests ────────────────────────────────────────────────────────────────

async function request<T>(path: string, accessToken: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: controller.signal,
    });
  } catch {
    // Network failure or timeout: never the raw fetch text.
    throw new BoardScanError(SCAN_NETWORK_MESSAGE, 0, 'network');
  } finally {
    clearTimeout(timer);
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new BoardScanError(
      typeof data.error === 'string' ? data.error : 'Something went wrong with this board.',
      res.status,
      typeof data.code === 'string' ? data.code : undefined,
    );
  }
  return data as T;
}

/** Send a board photo. Matching carries on on the server; poll getBoardScan for the pins. */
export function startBoardScan(
  imageBase64: string,
  accessToken: string,
  permission: BoardPhotoPermission,
): Promise<{ board: Board; duplicate: boolean }> {
  return request('/scan/board', accessToken, { method: 'POST', body: { imageBase64, permission } });
}

export function getBoardScan(boardId: string, accessToken: string): Promise<BoardView> {
  return request(`/scan/board/${encodeURIComponent(boardId)}`, accessToken);
}

/** "Send this photo": the crop becomes a pending contributed photo of pinId. Never published straight away. */
export function sendBoardCrop(boardId: string, boardPinId: string, pinId: string, accessToken: string): Promise<{ sent: true; imageId: string }> {
  return request(`/scan/board/${encodeURIComponent(boardId)}/pins/${encodeURIComponent(boardPinId)}/send`, accessToken, {
    method: 'POST',
    body: { pinId, consentGranted: true },
  });
}

// ── What to show when something fails ───────────────────────────────────────

export type BoardFailureKind = 'limit' | 'busy' | 'off' | 'gone' | 'auth' | 'photo' | 'network' | 'server';

export interface BoardFailure {
  kind: BoardFailureKind;
  title: string;
  message: string;
  /** Trying the same thing again can help. */
  retry: boolean;
}

/**
 * Plain-English copy for a failed board request. The server's own words are
 * shown only for its photo problems (400/413), which are written for
 * collectors; everything else gets fixed copy.
 */
export function boardFailure(err: unknown): BoardFailure {
  const e = err instanceof BoardScanError ? err : null;
  if (e?.code === 'daily_board_cap') {
    return { kind: 'limit', title: "You've used today's board scans", message: 'Board scans reset tomorrow. You can still scan one pin at a time, or add pins from the catalogue.', retry: false };
  }
  if (e?.code === 'rate_limited') {
    return { kind: 'server', title: 'Too many photos at once', message: 'Please wait a minute, then try again.', retry: true };
  }
  if (e?.code === 'global_board_cap' || e?.code === 'cap_unavailable' || e?.status === 503) {
    return { kind: 'busy', title: 'Board scanning is busy', message: 'Please try again later. You can still scan one pin at a time.', retry: false };
  }
  if (e?.status === 404 && e.code === 'not_found') {
    return { kind: 'gone', title: "This board isn't here any more", message: 'Boards are deleted after 30 days. You can scan it again.', retry: false };
  }
  if (e?.status === 404 && !e.code) {
    return { kind: 'off', title: "Board scanning isn't available", message: 'You can still scan one pin at a time.', retry: false };
  }
  if (e?.status === 401) {
    return { kind: 'auth', title: 'Please sign in again', message: 'Your session has ended. Sign in and try again.', retry: false };
  }
  if (e && (e.status === 400 || e.status === 413)) {
    return { kind: 'photo', title: "We couldn't use that photo", message: e.message, retry: false };
  }
  if (e?.status === 0) {
    return { kind: 'network', title: "Couldn't reach PinHunt", message: 'Check your connection and try again.', retry: true };
  }
  return { kind: 'server', title: "Couldn't read your board", message: 'Something went wrong on our side. Your photo is still here, so you can try again.', retry: true };
}

/** Plain-English copy for a failed "Send this photo". */
export function sendFailureMessage(err: unknown): string {
  const e = err instanceof BoardScanError ? err : null;
  if (e && [409, 429].includes(e.status)) return e.message;
  if (e?.code === 'pin_not_found') return "We couldn't find that pin.";
  return "Your photo wasn't sent. Please try again.";
}

// ── Adding to the collection ────────────────────────────────────────────────

export type BoardAddStatus = 'owned' | 'for_trade' | 'wanted';
type HeldStatus = BoardAddStatus | 'none' | undefined;

/**
 * Which ticked pins to set to `status`. Owned, For Trade and ISO stay
 * separate states: adding as ISO never takes a pin out of Owned or For Trade
 * (those are skipped and counted), and a pin already in that state is left
 * as it is. Owned or For Trade moves an ISO pin into the collection, as
 * everywhere else in the app. Adding as Owned leaves a For Trade pin For
 * Trade (it is owned already; keptForTrade).
 */
export function planBoardAdd(
  pinIds: string[],
  status: BoardAddStatus,
  currentStatus: (pinId: string) => HeldStatus,
): { apply: string[]; alreadyHeld: string[]; unchanged: string[]; keptForTrade: string[] } {
  const apply: string[] = [];
  const alreadyHeld: string[] = [];
  const unchanged: string[] = [];
  const keptForTrade: string[] = [];
  for (const id of new Set(pinIds)) {
    const now = currentStatus(id);
    if (now === status) unchanged.push(id);
    else if (status === 'wanted' && (now === 'owned' || now === 'for_trade')) alreadyHeld.push(id);
    else if (status === 'owned' && now === 'for_trade') keptForTrade.push(id);
    else apply.push(id);
  }
  return { apply, alreadyHeld, unchanged, keptForTrade };
}

export const BOARD_STATUS_LABEL: Record<BoardAddStatus, string> = { owned: 'Owned', for_trade: 'For Trade', wanted: 'ISO' };
