import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { CollectionEntry, CollectionMap } from '@/types/collection';
import type { CollectionStatus } from '@/types/pin';
import { usePinCatalogue } from '@/context/PinCatalogueContext';
import { useAuth } from '@/context/AuthContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { demoCatalogueSize } from '@/lib/demoMode';
import {
  CollectionPushQueue,
  reconcileCollectionEntry,
  type CollectionPushChange,
} from '@/context/collection-push-queue';
import {
  EMPTY_HOLDING,
  entryFromHolding,
  fromLegacy,
  holdingOf,
  holdsSomething,
  isHeld as holdingIsHeld,
  legacyQuantityOf,
  legacyStatusOf,
  normaliseHolding,
  sameHolding,
  withoutSplit,
  copiesOf,
  isOnIso,
  type Holding,
} from '@/utils/holding';

interface CollectionContextValue {
  collection: CollectionMap;
  setStatus: (pinId: string, status: CollectionStatus) => void;
  /** setStatus for many pins at once — one state update, batched sync. */
  setStatuses: (pinIds: string[], status: CollectionStatus) => void;
  adjustQuantity: (pinId: string, delta: number) => void;
  /**
   * Undo helper: put a pin back exactly as it was (status, copies, notes,
   * date added), or remove it when `snapshot` is undefined. One write.
   */
  restoreEntry: (pinId: string, snapshot: CollectionEntry | undefined) => void;
  /** restoreEntry for many pins at once (bulk Undo) — one state update, batched sync. */
  restoreEntries: (snapshots: Array<[pinId: string, snapshot: CollectionEntry | undefined]>) => void;
  setNotes: (pinId: string, notes: string) => void;
  /**
   * Per-copy write (#1098): set the whole holding for a pin (copies, For
   * Trade copies, ISO, ISO note). `null` or an empty holding removes it.
   */
  setHolding: (pinId: string, holding: Holding | null) => void;
  /** setHolding for many pins at once — one state update, batched sync. */
  setHoldings: (items: Array<[pinId: string, holding: Holding | null]>) => void;
  /**
   * Puts a pin on or takes it off the ISO and keeps its copies, so an owned
   * pin can stay on the ISO while hunting an upgrade (Owned + ISO). A pin
   * with For Trade copies can't go on the ISO: returns false and changes
   * nothing.
   */
  setIso: (pinId: string, on: boolean, note?: string | null) => boolean;
  /**
   * Sets how many of a held pin's copies are For Trade (0..copies); the rest
   * are kept. Taking copies For Trade takes the pin off the ISO. While
   * splits are off (PER_COPY_SPLITS, on from API level 3) any count above 0 means all copies.
   */
  setForTrade: (pinId: string, forTrade: number) => void;
  /**
   * Removes one copy of a held pin: a kept copy or a For Trade copy. The last
   * copy removes the pin, unless it is on the ISO, where it stays.
   */
  removeCopy: (pinId: string, kind: 'kept' | 'for_trade') => void;
  getEntry: (pinId: string) => CollectionEntry | undefined;
  /**
   * owned/forTrade/wanted count unique pins (Owned + ISO counts as owned and
   * ISO). `copies` is the sum of copies held (#1098: "312 pins · 340 copies").
   */
  counts: { owned: number; wanted: number; forTrade: number; copies: number };
  recentlyViewed: string[];
  markViewed: (pinId: string) => void;
  estimatedValue: number;
  /**
   * Called with pins the collector just added to their collection (moved to
   * owned or For Trade by setStatus/setStatuses), e.g. to spot a completed
   * set (#136). Not called for sync/hydration. Returns an unsubscribe.
   */
  onPinsAdded: (listener: (pinIds: string[]) => void) => () => void;
  /**
   * True once the signed-in collector's collection has been pulled from the
   * server this session (always true without Supabase or when signed out).
   * For prompts that must not act on a half-synced collection.
   */
  ready: boolean;
  /**
   * Whether the server stores per-copy holdings (migration 119), so Owned +
   * ISO and split counts survive a sync. False until the first pull shows the
   * new columns, and while the per-copy write is unavailable. Always true
   * without Supabase or when signed out (local only). Screens offer Owned +
   * ISO only when this is true.
   */
  perCopy: boolean;
  /** Changes not yet confirmed by the server (queued or in flight). */
  pendingCount: number;
  /**
   * Try to push everything pending now. Resolves with how many changes are
   * still unsynced afterwards (0 = safe to sign out).
   */
  flushPending: () => Promise<number>;
}

export { entryFromHolding } from '@/utils/holding';

/** The queued sync value for a holding (`null` = remove the pin). */
function changeFor(h: Holding | null | undefined): PendingPush {
  const v = h && holdsSomething(h) ? normaliseHolding(h) : EMPTY_HOLDING;
  return {
    owned: v.owned,
    forTrade: v.forTrade,
    iso: v.iso,
    isoNote: v.isoNote ?? null,
    status: legacyStatusOf(v),
    quantity: legacyQuantityOf(v),
  };
}

/** Normalises stored entries of any age (pre-quantity, pre-per-copy). */
export function normaliseEntries(raw: Record<string, Partial<CollectionEntry>>): CollectionMap {
  const out: CollectionMap = {};
  for (const [pinId, entry] of Object.entries(raw ?? {})) {
    const h = holdingOf(entry as CollectionEntry);
    if (h) out[pinId] = entryFromHolding(pinId, h, entry);
  }
  return out;
}

/**
 * A persisted pending write of any age, as a holding change. Oldest builds
 * stored a bare status, then {status, quantity}; this build stores the
 * holding. Legacy values are read against the cached entry, which already
 * shows that change, so an Owned + ISO pin keeps its ISO.
 */
export function normalisePendingPush(
  value: unknown,
  cached: CollectionEntry | undefined,
): PendingPush | null {
  const legacy = typeof value === 'string' ? { status: value, quantity: 1 } : value;
  if (!legacy || typeof legacy !== 'object') return null;
  const v = legacy as Partial<CollectionEntry>;
  if (typeof v.owned === 'number') return changeFor(holdingOf(v as CollectionEntry));
  if (typeof v.status !== 'string') return null;
  if (v.status === 'none') return changeFor(null);
  const cachedHolding = holdingOf(cached);
  const quantity = Math.max(1, Number(v.quantity) || 1);
  if (cached && cached.status === v.status && cached.quantity === quantity) return changeFor(cachedHolding);
  try {
    return changeFor(fromLegacy(cachedHolding, v.status, quantity));
  } catch {
    return null;
  }
}

const isMissingFunction = (error: { code?: string; message?: string } | null) =>
  !!error && (error.code === 'PGRST202' || /could not find the function/i.test(error.message ?? ''));
/** How long to wait before trying the per-copy write again after "not found". */
const HOLDING_RETRY_MS = 30_000;

const isSplitChange = (c: CollectionPushChange) =>
  typeof c.owned === 'number' && (c.forTrade ?? 0) > 0 && (c.forTrade ?? 0) < c.owned;

const isMissingColumn = (error: { code?: string; message?: string } | null) =>
  !!error && (error.code === '42703' || error.code === 'PGRST204' || /column .* does not exist/i.test(error.message ?? ''));

/** Columns for the pull; the legacy list works before migration 119. */
const PULL_COLUMNS = 'status, quantity, total_owned_qty, for_trade_qty, iso, iso_note, notes, created_at, pins(pinhunt_id)';
const PULL_COLUMNS_LEGACY = 'status, quantity, notes, created_at, pins(pinhunt_id)';

/** A pulled user_pins row as a holding, or null to skip it. */
export function holdingFromRow(row: Record<string, unknown>): Holding | null {
  if (typeof row.total_owned_qty === 'number') {
    const h = normaliseHolding({
      owned: row.total_owned_qty as number,
      forTrade: Number(row.for_trade_qty) || 0,
      iso: row.iso === true,
      isoNote: typeof row.iso_note === 'string' ? row.iso_note : null,
    });
    return holdsSomething(h) ? h : null;
  }
  const status = row.status as string;
  // Only accept statuses the app understands; skip anything else
  // (e.g. legacy values like 'traded' that may linger in old rows).
  if (!['owned', 'wanted', 'for_trade'].includes(status)) return null;
  return fromLegacy(null, status, Number(row.quantity) || 1);
}

const CollectionContext = createContext<CollectionContextValue | null>(null);

const STORAGE_KEY = '@pinhunt_collection_v1';
const VIEWED_KEY = '@pinhunt_viewed_v1';
// Which signed-in account the locally stored collection belongs to. Used to
// clear local data when a different account signs in on the same device.
const OWNER_KEY = '@pinhunt_collection_owner_v1';
// Status changes that failed to reach the server (offline / transient error),
// keyed by pinId. Flushed after the next successful pull or status change.
const PENDING_KEY = '@pinhunt_collection_pending_v1';

type PendingPush = CollectionPushChange & { status: CollectionStatus; owned: number; forTrade: number; iso: boolean };
type PendingPushes = Record<string, PendingPush>;
type PendingEnvelope = { ownerId: string; pushes: PendingPushes };

export function CollectionProvider({ children }: { children: React.ReactNode }) {
  const [collection, setCollection] = useState<CollectionMap>({});
  const latestCollectionRef = useRef<CollectionMap>({});
  const [recentlyViewed, setRecentlyViewed] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [collectionOwnerId, setCollectionOwnerId] = useState<string | null>(null);
  const { ensurePins } = usePinCatalogue();
  const { user } = useAuth();

  // The catalogue context caches only a slice of the catalogue; pins in the
  // user's collection may fall outside it. Pull any missing ones in so the
  // Collection tab, boards, and home screen can always render them.
  useEffect(() => {
    if (!loaded) return;
    const ids = Object.keys(collection);
    if (ids.length > 0) void ensurePins(ids);
  }, [loaded, collection, ensurePins]);

  useEffect(() => {
    Promise.all([
      AsyncStorage.getItem(STORAGE_KEY),
      AsyncStorage.getItem(VIEWED_KEY),
      AsyncStorage.getItem(OWNER_KEY),
    ]).then(async ([colData, viewData, ownerId]) => {
      if (!colData && demoCatalogueSize > 0) {
        // Large-collection demo (UX-051): a fresh install holds most of the
        // generated catalogue. Demo mode only (lib/demoMode.ts).
        const { buildLargeCatalogue, buildLargeCollection } = await import('../mock-data/largeFixture');
        const seeded = normaliseEntries(buildLargeCollection(buildLargeCatalogue(demoCatalogueSize)));
        latestCollectionRef.current = seeded;
        setCollection(seeded);
      } else if (colData) {
        // Any age of cache: pre-quantity and pre-per-copy entries are
        // normalised here (collection-mutation-ordering).
        const saved = normaliseEntries(JSON.parse(colData) as Record<string, CollectionEntry>);
        latestCollectionRef.current = saved;
        setCollection(saved);
        AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      }
      if (viewData) setRecentlyViewed(JSON.parse(viewData));
      setCollectionOwnerId(ownerId);
      setLoaded(true);
    });
  }, []);

  const userId = user?.id;
  const pendingOwnerRef = useRef<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  // null = not known yet (no pull this session).
  const [serverPerCopy, setServerPerCopy] = useState<boolean | null>(null);

  // ── Push helpers ────────────────────────────────────────────────────────────
  // Failed pushes are queued (per pin, last-write-wins) and retried after the
  // next successful pull or the next status change while signed in.
  const pushQueueRef = useRef<CollectionPushQueue | null>(null);
  // Set while a holding function answers "not found". On a server without
  // migration 119 (the pull shows no per-copy columns) that is permanent and
  // writes go to the legacy RPC. Otherwise it is a passing state, e.g. a
  // schema reload: the per-copy write is tried again after HOLDING_RETRY_MS,
  // on the next pull, and on Sign Out.
  const holdingRpcMissingRef = useRef(false);
  const legacyServerRef = useRef(false);
  const holdingRetryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // What the server holds per pin, as far as this session knows (pulled, then
  // updated by each accepted write; null = no row). Missing = not known.
  const serverHoldingsRef = useRef(new Map<string, Holding | null>());
  const serverPulledRef = useRef(false);

  const clearHoldingRpcMissing = useCallback(() => {
    if (holdingRetryRef.current) clearTimeout(holdingRetryRef.current);
    holdingRetryRef.current = null;
    if (!holdingRpcMissingRef.current || legacyServerRef.current) return;
    holdingRpcMissingRef.current = false;
    if (serverPulledRef.current) setServerPerCopy(true);
  }, []);
  useEffect(() => () => {
    if (holdingRetryRef.current) clearTimeout(holdingRetryRef.current);
  }, []);

  if (!pushQueueRef.current) {
    const markHoldingRpcMissing = () => {
      holdingRpcMissingRef.current = true;
      setServerPerCopy(false);
      if (legacyServerRef.current || holdingRetryRef.current) return;
      holdingRetryRef.current = setTimeout(() => {
        clearHoldingRpcMissing();
        pushQueueRef.current?.flush();
      }, HOLDING_RETRY_MS);
    };
    const accepted = (owner: string | null, pinId: string, change: CollectionPushChange) => {
      if (owner !== pendingOwnerRef.current) return; // the account changed meanwhile
      serverHoldingsRef.current.set(pinId, holdingOf(change as Partial<CollectionEntry>));
    };
    /**
     * Whether the legacy write stores this change as it is. Never for a split.
     * On a per-copy server the result also depends on the row already there
     * (119's adapter, mirrored by fromLegacy): e.g. "all For Trade" on a split
     * row would leave it split, and Owned + ISO would lose the ISO. Those wait
     * in the queue for the per-copy write instead.
     */
    const legacyStoresIt = (pinId: string, change: CollectionPushChange) => {
      if (isSplitChange(change)) return false;
      if (legacyServerRef.current || typeof change.owned !== 'number') return true;
      const held = serverHoldingsRef.current.get(pinId);
      if (held === undefined && !serverPulledRef.current) return false;
      return sameHolding(
        fromLegacy(held, change.status, change.quantity),
        holdingOf(change as Partial<CollectionEntry>),
      );
    };
    const sendLegacy = (pinId: string, change: CollectionPushChange) =>
      supabase.rpc('set_user_pin_status', {
        p_pinhunt_id: pinId,
        p_status: change.status,
        p_quantity: change.quantity,
      });
    const batchResult = (
      owner: string | null, items: Array<[string, CollectionPushChange]>, data: unknown, error: { message: string } | null,
    ) => {
      const failedKeys = Array.isArray(data) ? (data as { pinhunt_id: string }[]).map(f => f.pinhunt_id) : [];
      if (!error) for (const [pinId, change] of items) if (!failedKeys.includes(pinId)) accepted(owner, pinId, change);
      return { error, failedKeys };
    };
    pushQueueRef.current = new CollectionPushQueue({
      // Per-copy write (119), with the legacy write as a fallback. The
      // server derives the same status/quantity either way.
      send: async (pinId, change) => {
        const owner = pendingOwnerRef.current;
        if (!holdingRpcMissingRef.current && typeof change.owned === 'number') {
          const res = await supabase.rpc('set_user_pin_holding' as never, {
            p_pinhunt_id: pinId,
            p_total_owned_qty: change.owned,
            p_for_trade_qty: change.forTrade ?? 0,
            p_iso: change.iso ?? false,
            p_iso_note: change.isoNote ?? null,
          } as never);
          if (!isMissingFunction(res.error)) {
            if (!res.error) accepted(owner, pinId, change);
            return res;
          }
          markHoldingRpcMissing();
        }
        if (!legacyStoresIt(pinId, change)) {
          return { error: { message: 'per-copy write unavailable; kept for retry' } };
        }
        const res = await sendLegacy(pinId, change);
        if (!res.error) accepted(owner, pinId, change);
        return res;
      },
      // Migrations 119 / 044. If the batch call fails as a whole the queue
      // falls back to per-pin `send`.
      sendBatch: async items => {
        const owner = pendingOwnerRef.current;
        if (!holdingRpcMissingRef.current && items.every(([, c]) => typeof c.owned === 'number')) {
          const { data, error } = await supabase.rpc('set_user_pin_holdings' as never, {
            p_items: items.map(([pinId, change]) => ({
              pinhunt_id: pinId,
              total_owned_qty: change.owned,
              for_trade_qty: change.forTrade ?? 0,
              iso: change.iso ?? false,
              iso_note: change.isoNote ?? null,
            })),
          } as never);
          if (!isMissingFunction(error)) {
            return batchResult(owner, items, data, error);
          }
          markHoldingRpcMissing();
        }
        // Changes the legacy write can't store stay queued; the rest go now.
        const sendable = items.filter(([pinId, change]) => legacyStoresIt(pinId, change));
        const held = items.filter(([pinId, change]) => !legacyStoresIt(pinId, change)).map(([pinId]) => pinId);
        if (sendable.length === 0) return { error: null, failedKeys: held };
        const { data, error } = await supabase.rpc('set_user_pin_statuses' as never, {
          p_items: sendable.map(([pinId, change]) => ({
            pinhunt_id: pinId,
            status: change.status,
            quantity: change.quantity,
          })),
        } as never);
        const result = batchResult(owner, sendable, data, error);
        return { error: result.error, failedKeys: [...result.failedKeys, ...held] };
      },
      onPendingChange: pending => {
        setPendingCount(Object.keys(pending).length);
        const ownerId = pendingOwnerRef.current;
        if (!ownerId) {
          AsyncStorage.removeItem(PENDING_KEY);
          return;
        }
        const envelope: PendingEnvelope = {
          ownerId,
          pushes: pending as PendingPushes,
        };
        AsyncStorage.setItem(PENDING_KEY, JSON.stringify(envelope));
      },
      onError: message => {
        console.warn('[collection] sync push failed:', message);
      },
    });
  }
  const pushQueue = pushQueueRef.current;

  const flushPending = useCallback(() => {
    pushQueue.flush();
  }, [pushQueue]);

  // Awaitable flush for Sign Out: resolves with the number of changes that
  // are still unsynced once in-flight pushes have settled.
  const flushPendingAndCount = useCallback(async () => {
    clearHoldingRpcMissing();
    pushQueue.flush();
    await pushQueue.waitForIdle();
    return pushQueue.entries().length;
  }, [pushQueue, clearHoldingRpcMissing]);

  // ── Pull & reconcile ────────────────────────────────────────────────────────
  // Pull the signed-in user's collection from Supabase. For a returning user
  // on this device the server is authoritative (removals made elsewhere are
  // applied here, except entries with pending unpushed changes). On first
  // sign-in on this device, local guest entries are kept and pushed up. If a
  // *different* account was previously synced here, local data is cleared
  // first so collections never bleed between accounts.
  const pulledForUserRef = useRef<string | null>(null);
  const [pulledUserId, setPulledUserId] = useState<string | null>(null);

  useEffect(() => {
    if (!loaded || !isSupabaseConfigured) return;

    if (!user) {
      // Signed out: if the local collection belonged to a synced account,
      // clear it so the next user (or guest) doesn't inherit it.
      pulledForUserRef.current = null;
      setPulledUserId(null);
      pendingOwnerRef.current = null;
      pushQueue.clear();
      AsyncStorage.getItem(OWNER_KEY).then(owner => {
        if (!owner) return;
        latestCollectionRef.current = {};
        setCollection({});
        setCollectionOwnerId(null);
        AsyncStorage.multiRemove([STORAGE_KEY, OWNER_KEY, PENDING_KEY]);
      });
      return;
    }

    if (pulledForUserRef.current === user.id) return;
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const attempt = async (triesLeft: number) => {
      const [owner, rawPending] = await Promise.all([
        AsyncStorage.getItem(OWNER_KEY),
        AsyncStorage.getItem(PENDING_KEY),
      ]);
      if (cancelled) return;
      const returningUser = owner === user.id;
      pendingOwnerRef.current = user.id;
      pushQueue.clear();
      serverHoldingsRef.current = new Map();
      serverPulledRef.current = false;
      if (returningUser && rawPending) {
        try {
          const parsed = JSON.parse(rawPending) as unknown;
          const rawPushes =
            typeof parsed === 'object' &&
            parsed !== null &&
            'ownerId' in parsed &&
            'pushes' in parsed
              ? (parsed as PendingEnvelope).ownerId === user.id
                ? (parsed as PendingEnvelope).pushes
                : {}
              : (parsed as Record<string, unknown>);
          const normalised: PendingPushes = {};
          for (const [pinId, value] of Object.entries(rawPushes)) {
            const change = normalisePendingPush(value, latestCollectionRef.current[pinId]);
            if (change) normalised[pinId] = change;
          }
          pushQueue.hydrate(normalised);
        } catch {
          pushQueue.clear();
        }
      }
      if (owner && owner !== user.id) {
        // A different account's data is on this device — clear it.
        pushQueue.clear();
        latestCollectionRef.current = {};
        setCollection({});
        await AsyncStorage.multiRemove([STORAGE_KEY, PENDING_KEY]);
      }

      // Typed loosely: the generated types predate migration 119's columns.
      type PullResult = { data: Record<string, any>[] | null; error: { code?: string; message: string } | null };
      const pull = (columns: string) =>
        supabase.from('user_pins').select(columns).eq('user_id', user.id) as unknown as PromiseLike<PullResult>;
      let { data, error } = await pull(PULL_COLUMNS);
      const legacyServer = isMissingColumn(error);
      if (legacyServer) {
        // Before migration 119: legacy columns only.
        ({ data, error } = await pull(PULL_COLUMNS_LEGACY));
      }
      if (cancelled) return;
      if (!error && data) {
        // The pull settles which server this is, and clears an earlier
        // "not found" so the flush below tries the per-copy write again.
        serverPulledRef.current = true;
        legacyServerRef.current = legacyServer;
        if (legacyServer) holdingRpcMissingRef.current = true;
        else clearHoldingRpcMissing();
        setServerPerCopy(!legacyServer);
        for (const row of data) {
          const pinId = row.pins?.pinhunt_id;
          // A write accepted while the pull was in flight is newer.
          if (pinId && !serverHoldingsRef.current.has(pinId)) serverHoldingsRef.current.set(pinId, holdingFromRow(row));
        }
      }
      if (error || !data) {
        console.warn('[collection] sync pull failed:', error?.message ?? 'no data');
        if (triesLeft > 0) retryTimer = setTimeout(() => attempt(triesLeft - 1), 5000);
        return;
      }

      pulledForUserRef.current = user.id;
      setPulledUserId(user.id);
      AsyncStorage.setItem(OWNER_KEY, user.id);
      setCollectionOwnerId(user.id);
      // Reconciled synchronously against the latest state, before the flush
      // below: inside a state updater it ran at render time, after a fast
      // flush had already cleared the pending write it should have kept.
      {
        const prev = latestCollectionRef.current;
        const next: CollectionMap = {};
        const serverIds = new Set<string>();
        for (const row of data) {
          const pinId = row.pins?.pinhunt_id;
          const holding = pinId ? holdingFromRow(row) : null;
          if (!pinId || !holding) continue;
          serverIds.add(pinId);
          const serverEntry = entryFromHolding(pinId, holding, {
            notes: row.notes ?? prev[pinId]?.notes ?? '',
            dateAdded: prev[pinId]?.dateAdded ?? row.created_at ?? new Date().toISOString(),
          });
          next[pinId] = reconcileCollectionEntry(
            serverEntry,
            prev[pinId],
            pushQueue.has(pinId),
          );
        }
        // Keep local entries not on the server when: first sync for this
        // account here (adopt guest data — push it up), or the entry has a
        // pending unpushed change.
        for (const entry of Object.values(prev)) {
          if (serverIds.has(entry.pinId)) continue;
          if (!returningUser || pushQueue.has(entry.pinId)) {
            next[entry.pinId] = entry;
            if (!returningUser) {
              pushQueue.stage(entry.pinId, changeFor(holdingOf(entry)));
            }
          }
        }
        AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        latestCollectionRef.current = next;
        setCollection(next);
      }
      flushPending();
    };

    void attempt(3);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [loaded, user?.id, flushPending, pushQueue, clearHoldingRpcMissing]);

  const addedListenersRef = useRef(new Set<(pinIds: string[]) => void>());
  const onPinsAdded = useCallback((listener: (pinIds: string[]) => void) => {
    addedListenersRef.current.add(listener);
    return () => { addedListenersRef.current.delete(listener); };
  }, []);
  const emitAdded = useCallback((pinIds: string[]) => {
    if (pinIds.length === 0) return;
    for (const listener of addedListenersRef.current) listener(pinIds);
  }, []);

  /**
   * The one write path: applies holdings to the latest state synchronously
   * (so repeated taps before a render compound), persists, queues the sync
   * per pin (coalesced with anything in flight) and reports newly held pins.
   * `base` keeps notes and date added, e.g. for Undo. Restores don't report
   * pins as added (as before), so Undo never triggers a set-complete prompt.
   */
  const applyHoldings = useCallback((
    items: Array<[pinId: string, holding: Holding | null, base?: Partial<CollectionEntry>]>,
    { reportAdded = true }: { reportAdded?: boolean } = {},
  ) => {
    if (items.length === 0) return;
    const prev = latestCollectionRef.current;
    const next: CollectionMap = { ...prev };
    const changes: Array<[string, PendingPush]> = [];
    const newlyHeld: string[] = [];
    for (const [pinId, raw, base] of items) {
      const existing = prev[pinId];
      // No split rows until the server allows them (PER_COPY_SPLITS).
      const h = raw && holdsSomething(raw) ? withoutSplit(normaliseHolding(raw)) : null;
      if (reportAdded && h && holdingIsHeld(h) && !holdingIsHeld(holdingOf(existing))) newlyHeld.push(pinId);
      changes.push([pinId, changeFor(h)]);
      if (!h) delete next[pinId];
      else next[pinId] = entryFromHolding(pinId, h, base ?? existing);
    }
    if (userId && isSupabaseConfigured) {
      if (pendingOwnerRef.current !== userId) {
        pendingOwnerRef.current = userId;
        pushQueue.clear();
      }
      pushQueue.enqueueMany(changes);
      // Piggyback: retry anything that failed earlier.
      pushQueue.flush();
    }
    latestCollectionRef.current = next;
    setCollection(next);
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    emitAdded(newlyHeld);
  }, [userId, pushQueue, emitAdded]);

  const setHolding = useCallback((pinId: string, holding: Holding | null) => {
    applyHoldings([[pinId, holding]]);
  }, [applyHoldings]);

  const setHoldings = useCallback((items: Array<[string, Holding | null]>) => {
    const seen = new Map(items);
    applyHoldings([...seen.entries()]);
  }, [applyHoldings]);

  const setIso = useCallback((pinId: string, on: boolean, note?: string | null) => {
    const h = holdingOf(latestCollectionRef.current[pinId]) ?? EMPTY_HOLDING;
    if (on && h.forTrade > 0) return false;
    applyHoldings([[pinId, { ...h, iso: on, isoNote: on ? (note ?? h.isoNote ?? null) : null }]]);
    return true;
  }, [applyHoldings]);

  const setForTrade = useCallback((pinId: string, forTrade: number) => {
    const h = holdingOf(latestCollectionRef.current[pinId]);
    if (!h || h.owned === 0) return;
    const n = Math.max(0, Math.min(h.owned, Math.trunc(forTrade)));
    if (n === h.forTrade) return;
    applyHoldings([[pinId, { ...h, forTrade: n, iso: n > 0 ? false : h.iso, isoNote: n > 0 ? null : h.isoNote }]]);
  }, [applyHoldings]);

  const removeCopy = useCallback((pinId: string, kind: 'kept' | 'for_trade') => {
    const h = holdingOf(latestCollectionRef.current[pinId]);
    if (!h || h.owned === 0) return;
    const fromTrade = kind === 'for_trade' ? h.forTrade > 0 : h.forTrade === h.owned;
    applyHoldings([[pinId, { ...h, owned: h.owned - 1, forTrade: fromTrade ? h.forTrade - 1 : h.forTrade }]]);
  }, [applyHoldings]);

  // Legacy status writes, mapped exactly as the server maps them (119).
  const statusHolding = (pinId: string, status: CollectionStatus) => {
    const existing = latestCollectionRef.current[pinId];
    return fromLegacy(holdingOf(existing), status, existing?.quantity ?? 1);
  };

  const setStatus = useCallback((pinId: string, status: CollectionStatus) => {
    applyHoldings([[pinId, statusHolding(pinId, status)]]);
  }, [applyHoldings]);

  const setStatuses = useCallback((pinIds: string[], status: CollectionStatus) => {
    const ids = [...new Set(pinIds)];
    applyHoldings(ids.map(pinId => [pinId, statusHolding(pinId, status)]));
  }, [applyHoldings]);

  const adjustQuantity = useCallback((pinId: string, delta: number) => {
    const existing = latestCollectionRef.current[pinId];
    const h = holdingOf(existing);
    if (!existing || !h || !holdingIsHeld(h)) return;
    const quantity = Math.max(1, h.owned + Math.trunc(delta));
    if (quantity === h.owned) return;
    applyHoldings([[pinId, fromLegacy(h, legacyStatusOf(h), quantity)]]);
  }, [applyHoldings]);

  const restoreEntry = useCallback((pinId: string, snapshot: CollectionEntry | undefined) => {
    // Coalesced per pin with any in-flight change, so the restore wins (collection-mutation-ordering).
    applyHoldings([[pinId, holdingOf(snapshot), snapshot]], { reportAdded: false });
  }, [applyHoldings]);

  const restoreEntries = useCallback((snapshots: Array<[string, CollectionEntry | undefined]>) => {
    applyHoldings(snapshots.map(([pinId, snapshot]) => [pinId, holdingOf(snapshot), snapshot]), { reportAdded: false });
  }, [applyHoldings]);

  const setNotes = useCallback((pinId: string, notes: string) => {
    setCollection(prev => {
      const entry = prev[pinId];
      if (!entry) return prev;
      const next = { ...prev, [pinId]: { ...entry, notes } };
      AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      latestCollectionRef.current = next;
      return next;
    });
  }, []);

  const visibleCollection =
    collectionOwnerId && collectionOwnerId !== userId ? {} : collection;

  const getEntry = useCallback(
    (pinId: string) => visibleCollection[pinId],
    [visibleCollection],
  );

  const markViewed = useCallback((pinId: string) => {
    setRecentlyViewed(prev => {
      const next = [pinId, ...prev.filter(id => id !== pinId)].slice(0, 12);
      AsyncStorage.setItem(VIEWED_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const entries = Object.values(visibleCollection);
  const counts = {
    owned: entries.filter(e => e.status === 'owned').length,
    // ISO includes Owned + ISO pins (their status reads 'owned').
    wanted: entries.filter(isOnIso).length,
    forTrade: entries.filter(e => e.status === 'for_trade').length,
    copies: entries.reduce((sum, e) => sum + copiesOf(e), 0),
  };

  // Estimated value is computed by the calling screen from PINS + collection
  const estimatedValue = 0; // placeholder; real computation done in Collection screen

  if (!loaded) return null;

  return (
    <CollectionContext.Provider
      value={{
        collection: visibleCollection,
        setStatus,
        setStatuses,
        adjustQuantity,
        restoreEntry,
        restoreEntries,
        setNotes,
        setHolding,
        setHoldings,
        setIso,
        setForTrade,
        removeCopy,
        getEntry,
        counts,
        recentlyViewed,
        markViewed,
        estimatedValue,
        onPinsAdded,
        ready: !isSupabaseConfigured || !user || pulledUserId === user.id,
        perCopy: !isSupabaseConfigured || !user || serverPerCopy === true,
        pendingCount,
        flushPending: flushPendingAndCount,
      }}
    >
      {children}
    </CollectionContext.Provider>
  );
}

export function useCollection() {
  const ctx = useContext(CollectionContext);
  if (!ctx) throw new Error('useCollection must be inside CollectionProvider');
  return ctx;
}
