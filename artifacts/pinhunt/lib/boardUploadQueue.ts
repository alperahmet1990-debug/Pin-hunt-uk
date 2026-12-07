/**
 * Admin "Drop boards" (#926): board photos waiting to be sent to
 * POST /admin/board-scans, one at a time.
 *
 * The queue lives in this module, not in the Board Scans screen, so it keeps
 * sending when the admin leaves the screen and shows its progress again on
 * return. Each photo is read only when its turn comes. Once sent, a board is
 * processed by the server's own queue, as a single upload always was.
 */
import { useSyncExternalStore } from 'react';
import { API_BASE } from '@/lib/apiBase';
import { preparePhoto, type PendingUpload } from '@/utils/bulkImageUpload';

/** Most photos one drop can hold. */
export const MAX_BOARD_PHOTOS = 20;
/** The server keeps boards at up to 6000 px (routes/board-scans.ts); web photos are sent no bigger. */
const BOARD_MAX_SIDE = 6000;
/** One photo's upload; a stalled request fails and the queue moves on. */
export const BOARD_UPLOAD_TIMEOUT_MS = 120_000;

export type BoardBasis = 'own_photo' | 'contributor_permission';

/** The permission record sent with every board in a drop. */
export interface BoardPermission {
  basis: BoardBasis;
  contributorName?: string;
  contributorHandle?: string;
  evidence?: string;
  processing: boolean;
  publicDisplay: boolean;
  notThirdPartyCatalogue: boolean;
}

export type BoardUploadState = 'waiting' | 'sending' | 'sent' | 'duplicate' | 'failed';

export interface BoardUpload {
  key: string;
  name: string;
  state: BoardUploadState;
  /** The board's id once the server has it (sent or duplicate). */
  scanId?: string;
  error?: string;
}

interface Job extends BoardUpload {
  source: File | string;
  title?: string;
  setHint?: string;
  permission: BoardPermission;
}

const OFF_MESSAGE = 'Board scanning is not switched on for this server (BOARD_SCAN_ENABLED).';

let jobs: Job[] = [];
let snapshot: BoardUpload[] = [];
let token: string | null = null;
/** The account the queued photos belong to. */
let owner: string | null = null;
let inFlight: AbortController | null = null;
let running = false;
let seq = 0;
const listeners = new Set<() => void>();

function publish() {
  snapshot = jobs.map(({ key, name, state, scanId, error }) => ({ key, name, state, scanId, error }));
  for (const l of listeners) l();
}

function update(key: string, patch: Partial<Job>) {
  jobs = jobs.map((j) => (j.key === key ? { ...j, ...patch } : j));
  publish();
}

async function sendOne(job: Job): Promise<{ scanId: string; duplicate: boolean }> {
  const { base64 } = await preparePhoto(job.source, BOARD_MAX_SIDE);
  const ctrl = new AbortController();
  inFlight = ctrl;
  const timer = setTimeout(() => ctrl.abort(), BOARD_UPLOAD_TIMEOUT_MS);
  ctrl.signal.addEventListener('abort', () => clearTimeout(timer));
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/admin/board-scans`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: base64, title: job.title, setHint: job.setHint, permission: job.permission }),
      signal: ctrl.signal,
    });
  } catch (e) {
    if (ctrl.signal.aborted) {
      throw new Error('No answer from the server. It may have arrived: check Recent boards before trying again.');
    }
    throw e;
  } finally {
    clearTimeout(timer);
    if (inFlight === ctrl) inFlight = null;
  }
  if (res.status === 404) throw Object.assign(new Error(OFF_MESSAGE), { stopAll: true });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // The daily limit or a server that is off fails every photo after this one too.
    throw Object.assign(new Error(data.error ?? `Upload failed (${res.status}).`), { stopAll: res.status === 429 });
  }
  return { scanId: String(data.scan?.id ?? ''), duplicate: data.duplicate === true };
}

async function run() {
  if (running) return;
  running = true;
  try {
    for (let job = jobs.find((j) => j.state === 'waiting'); job; job = jobs.find((j) => j.state === 'waiting')) {
      update(job.key, { state: 'sending', error: undefined });
      const key = job.key;
      try {
        const { scanId, duplicate } = await sendOne(job);
        update(key, { state: duplicate ? 'duplicate' : 'sent', scanId });
      } catch (e) {
        if (!jobs.some((j) => j.key === key)) continue; // the queue was cleared meanwhile
        const error = e instanceof Error ? e.message : 'Upload failed.';
        update(job.key, { state: 'failed', error });
        if ((e as { stopAll?: boolean }).stopAll) {
          jobs = jobs.map((j) => (j.state === 'waiting' ? { ...j, state: 'failed', error } : j));
          publish();
        }
      }
    }
  } finally {
    running = false;
  }
}

/**
 * Queue a drop of photos, all with the same permission record. A label is
 * numbered across the drop ("Toy Story 1", "Toy Story 2", …) when there is
 * more than one photo. Returns the queued photos' keys.
 */
export function queueBoards(
  userId: string | undefined,
  accessToken: string,
  photos: PendingUpload[],
  details: { title?: string; setHint?: string; permission: BoardPermission },
): string[] {
  bindBoardUploadsToUser(userId);
  token = accessToken;
  const many = photos.length > 1;
  const added: Job[] = photos.map((p, i) => ({
    key: `${++seq}:${p.key}`,
    // Numbered, so a drop of photos with the same file name can be told apart.
    name: many ? `${i + 1}. ${p.name}` : p.name,
    source: p.source,
    state: 'waiting',
    title: details.title ? (many ? `${details.title} ${i + 1}` : details.title) : undefined,
    setHint: details.setHint,
    permission: details.permission,
  }));
  jobs = [...jobs, ...added];
  publish();
  void run();
  return added.map((j) => j.key);
}

/** Send a failed photo again. */
export function retryBoard(key: string, accessToken: string): void {
  token = accessToken;
  update(key, { state: 'waiting', error: undefined });
  void run();
}

/**
 * Tie the queue to the signed-in account: a different account (or none)
 * drops the previous account's photos and stops sending them.
 */
export function bindBoardUploadsToUser(userId: string | undefined): void {
  const who = userId ?? null;
  if (who === owner) return;
  owner = who;
  inFlight?.abort();
  inFlight = null;
  jobs = [];
  token = null;
  publish();
}

/** Clear the photos that are done with (sent, already scanned or failed). */
export function clearFinishedBoards(): void {
  jobs = jobs.filter((j) => j.state === 'waiting' || j.state === 'sending');
  publish();
}

export function subscribeBoardUploads(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getBoardUploads(): BoardUpload[] {
  return snapshot;
}

export function useBoardUploads(): BoardUpload[] {
  return useSyncExternalStore(subscribeBoardUploads, getBoardUploads, getBoardUploads);
}

/** Tests only. */
export function resetBoardUploadsForTests(): void {
  inFlight?.abort();
  inFlight = null;
  jobs = [];
  token = null;
  owner = null;
  running = false;
  publish();
}
