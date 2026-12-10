/**
 * Live photos → On pin pages → eBay, to check (was the "Review eBay
 * additions" screen). App Creator only.
 *
 * Everything the eBay seller pipeline added to the catalogue, for the
 * maintainer to look at one by one (9 Dec 2026):
 *
 *   Photos             seller photos live on pin pages. Keep confirms one and
 *                      takes it out of the queue; Remove takes it down (the
 *                      pin goes back to its earlier photo, or to none).
 *   Waiting to go live seller photos confirmed but never published: publish
 *                      or reject each one (bulk publishing is paused).
 *   New pins           pins made from a seller listing. Keep confirms one;
 *                      Remove hides it from the catalogue (owners still see
 *                      it), and Undo brings it back.
 *
 * API: routes/bulk-images.ts (/review/*, /items/:id/publish, /items/:id/skip).
 * Rules: services/bulkImages/additionsReview.ts.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import { formatDate } from '@/utils/format';
import { useFormatMarket } from '@/hooks/useFormatMarket';
import { isSafeListingUrl } from '@/utils/safeListingUrl';
import { openListingUrl } from '@/utils/openListingUrl';
import { Btn, FilterChip, LiveRow, Tag, linkHitSlop, liveStyles } from './shared';

type Tab = 'photos' | 'waiting' | 'pins';
export type ReviewState = 'to_review' | 'confirmed' | 'removed';

export interface ReviewPhoto {
  itemId: string; batchId: string; seller: string | null; pinhuntId: string | null; pinTitle: string | null;
  pinImageUrl: string | null; live: boolean; hasEarlierPhoto: boolean; publishedAt: string | null;
  listingTitle: string | null; listingUrl: string | null; state: ReviewState; note: string | null; reviewedAt: string | null;
}
export interface WaitingPhoto {
  itemId: string; batchId: string; seller: string | null; status: string; pinhuntId: string | null; pinTitle: string | null;
  pinHasPhoto: boolean; listingTitle: string | null; listingUrl: string | null; confirmedAt: string | null;
  originalUrl: string | null; cleanedUrl: string | null;
}
export interface ReviewPin {
  pinId: string; pinhuntId: string; title: string | null; imageUrl: string | null; collection: string | null;
  releaseYear: number | null; createdAt: string; listingUrl: string | null; listingTitle: string | null;
  hidden: boolean; state: ReviewState; note: string | null; reviewedAt: string | null;
}
export interface ReviewSummary {
  photos: { to_review: number; confirmed: number; removed: number; waiting: number; bySeller: Record<string, number> };
  pins: { to_review: number; confirmed: number; removed: number };
  bulkAutomationPaused: boolean;
}

const STATE_LABELS: Record<ReviewState, string> = { to_review: 'To review', confirmed: 'Kept', removed: 'Removed' };
/** Quick reasons (saved with the decision). */
export const PHOTO_REMOVE_REASONS = ['Wrong pin', 'Backing card or stand', 'Poor quality', 'Not the seller’s photo'];
export const PIN_REMOVE_REASONS = ['Not a real release', 'Duplicate of another pin', 'Details are wrong'];

/** Short dates in the admin's home-market format. */
function useDay() {
  const market = useFormatMarket();
  return (iso: string | null) => (iso ? formatDate(iso, 'short', { market }) : '');
}

export function useReviewApi() {
  const { session } = useAuth();
  const token = session?.access_token;
  return useCallback(async <T,>(path: string, init?: { method?: string; body?: unknown }): Promise<T> => {
    const res = await fetch(`${API_BASE}${path}`, {
      method: init?.method ?? 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 404 && path.startsWith('/admin/bulk-images/review/summary')) {
      throw new Error('The bulk image matcher is not switched on for this server.');
    }
    if (!res.ok) throw Object.assign(new Error(data.error ?? `Request failed (${res.status})`), { code: data.code as string | undefined });
    return data as T;
  }, [token]);
}
type Api = ReturnType<typeof useReviewApi>;

export function EbayReviewPanel() {
  const colors = useColors();
  const api = useReviewApi();
  const [tab, setTab] = useState<Tab>('photos');
  const [summary, setSummary] = useState<ReviewSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    try {
      setSummary(await api<ReviewSummary>('/admin/bulk-images/review/summary'));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the review.');
    }
  }, [api]);
  useEffect(() => { loadSummary(); }, [loadSummary]);

  const tabs: Array<[Tab, string, number | undefined]> = [
    ['photos', 'Photos', summary?.photos.to_review],
    ['waiting', 'Waiting to go live', summary?.photos.waiting],
    ['pins', 'New pins', summary?.pins.to_review],
  ];

  return (
    <View style={{ gap: 12 }}>
      {summary?.bulkAutomationPaused && (
        <View testID="review-paused" style={[liveStyles.notice, { borderColor: colors.homeLine }]}>
          <Feather name="pause-circle" size={14} color={colors.homeMuted} />
          <Text style={[liveStyles.meta, { color: colors.homeInk, flex: 1 }]}>
            Auto-confirm and Publish all are paused. New seller photos wait under Waiting to go live until you publish them.
          </Text>
        </View>
      )}
      {error && <Text style={[liveStyles.note, { color: colors.destructive }]}>{error}</Text>}

      <View style={liveStyles.wrap}>
        {tabs.map(([key, label, n]) => (
          <FilterChip key={key} label={n === undefined ? label : `${label} · ${n}`} on={tab === key} onPress={() => setTab(key)} testID={`review-tab-${key}`} />
        ))}
      </View>

      {tab === 'photos' && <PhotosTab api={api} summary={summary} onChanged={loadSummary} />}
      {tab === 'waiting' && <WaitingTab api={api} onChanged={loadSummary} />}
      {tab === 'pins' && <PinsTab api={api} summary={summary} onChanged={loadSummary} />}
    </View>
  );
}

/** A page of a list, with Load more. */
function usePaged<T>(load: (offset: number) => Promise<{ items: T[]; nextOffset: number | null; total: number }>, deps: unknown[]) {
  const [items, setItems] = useState<T[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const fetchPage = useCallback(async (offset = 0) => {
    setLoading(true);
    setError(null);
    try {
      const r = await load(offset);
      setItems((prev) => (offset === 0 ? r.items : [...prev, ...r.items]));
      setNextOffset(r.nextOffset);
      setTotal(r.total);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load.');
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { fetchPage(0); }, [fetchPage]);
  const drop = (pred: (x: T) => boolean) => { setItems((prev) => prev.filter((x) => !pred(x))); setTotal((t) => (t === null ? t : t - 1)); };
  return { items, nextOffset, total, loading, error, more: () => nextOffset !== null && fetchPage(nextOffset), drop };
}

function ListFooter({ loading, nextOffset, onMore, empty, error }: { loading: boolean; nextOffset: number | null; onMore: () => void; empty: string | null; error: string | null }) {
  const colors = useColors();
  if (error) return <Text style={[liveStyles.note, { color: colors.destructive }]}>{error}</Text>;
  if (loading) return <ActivityIndicator style={{ marginTop: 16 }} color={colors.homeCoral} />;
  if (empty) return <Text style={[liveStyles.note, { color: colors.homeMuted }]}>{empty}</Text>;
  if (nextOffset === null) return null;
  return <View style={{ alignSelf: 'center' }}><Btn label="Load more" onPress={onMore} /></View>;
}

function StateChips({ state, setState, counts }: { state: ReviewState; setState: (s: ReviewState) => void; counts?: Record<ReviewState, number> }) {
  return (
    <View style={liveStyles.wrap}>
      {(Object.keys(STATE_LABELS) as ReviewState[]).map((s) => (
        <FilterChip key={s} label={counts ? `${STATE_LABELS[s]} · ${counts[s]}` : STATE_LABELS[s]} on={state === s} onPress={() => setState(s)} testID={`review-state-${s}`} />
      ))}
    </View>
  );
}

function Listing({ title, url }: { title: string | null; url: string | null }) {
  const colors = useColors();
  if (!title && !url) return null;
  // Only https eBay / Pin & Pop links may be opened. Otherwise the title
  // still shows, as plain text with no link.
  if (!isSafeListingUrl(url)) {
    if (!title) return null;
    return (
      <View testID="listing-title" style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
        <Text style={[liveStyles.meta, { color: colors.homeMuted, flex: 1 }]} numberOfLines={2}>{title}</Text>
      </View>
    );
  }
  return (
    <Pressable onPress={() => openListingUrl(url)} accessibilityRole="link"
      accessibilityLabel={`eBay listing: ${title ?? 'open'}`} hitSlop={linkHitSlop(17)}
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
      <Feather name="external-link" size={12} color={colors.homeMuted} />
      <Text style={[liveStyles.meta, { color: colors.homeMuted, flex: 1 }]} numberOfLines={2}>{title ?? 'eBay listing'}</Text>
    </Pressable>
  );
}

function ReasonPicker({ prompt, reasons, busy, onPick, onCancel }: {
  prompt: string; reasons: string[]; busy: boolean; onPick: (r: string) => void; onCancel: () => void;
}) {
  const colors = useColors();
  return (
    <View style={{ gap: 8 }}>
      <Text style={[liveStyles.note, { color: colors.homeInk }]}>{prompt}</Text>
      <View style={liveStyles.wrap}>
        {reasons.map((r) => <Btn key={r} label={r} kind="danger" disabled={busy} onPress={() => onPick(r)} />)}
        <Btn label="Cancel" disabled={busy} onPress={onCancel} />
      </View>
    </View>
  );
}

/** Busy/error state for one row's actions; `onDone` runs after a success. */
function useRun(onDone: () => void, onError?: (e: unknown) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await work(); onDone(); } catch (e) {
      onError?.(e);
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally { setBusy(false); }
  };
  return { busy, error, setError, run };
}

// ── Photos ───────────────────────────────────────────────────────────────────

function PhotosTab({ api, summary, onChanged }: { api: Api; summary: ReviewSummary | null; onChanged: () => void }) {
  const colors = useColors();
  const router = useRouter();
  const [state, setState] = useState<ReviewState>('to_review');
  const [seller, setSeller] = useState<string | null>(null);
  const list = usePaged<ReviewPhoto>(async (offset) => {
    const q = `state=${state}&offset=${offset}${seller ? `&seller=${encodeURIComponent(seller)}` : ''}`;
    const r = await api<{ photos: ReviewPhoto[]; nextOffset: number | null; total: number }>(`/admin/bulk-images/review/photos?${q}`);
    return { items: r.photos, nextOffset: r.nextOffset, total: r.total };
  }, [api, state, seller]);
  const sellers = Object.entries(summary?.photos.bySeller ?? {}).sort((a, b) => b[1] - a[1]);

  return (
    <View style={{ gap: 12 }}>
      <StateChips state={state} setState={setState} counts={summary ? summary.photos : undefined} />
      {state === 'to_review' && sellers.length > 1 && (
        <View style={liveStyles.wrap}>
          <FilterChip label="All sellers" on={!seller} onPress={() => setSeller(null)} />
          {sellers.map(([name, n]) => <FilterChip key={name} label={`${name} · ${n}`} on={seller === name} onPress={() => setSeller(name)} />)}
        </View>
      )}
      {list.total !== null && list.total > 0 && (
        <Text style={[liveStyles.meta, { color: colors.homeMuted }]}>{list.total} photo{list.total === 1 ? '' : 's'}, newest first</Text>
      )}
      {list.items.map((p) => (
        <PhotoRow key={p.itemId} photo={p} api={api}
          onOpenPin={p.pinhuntId ? () => router.push(`/pin/${p.pinhuntId}` as Href) : undefined}
          onDone={() => { list.drop((x) => x.itemId === p.itemId); onChanged(); }} />
      ))}
      <ListFooter loading={list.loading} nextOffset={list.nextOffset} onMore={list.more} error={list.error}
        empty={!list.loading && list.items.length === 0 ? (state === 'to_review' ? 'Nothing left to review here.' : `No ${STATE_LABELS[state].toLowerCase()} photos.`) : null} />
    </View>
  );
}

function PhotoRow({ photo: p, api, onOpenPin, onDone }: { photo: ReviewPhoto; api: Api; onOpenPin?: () => void; onDone: () => void }) {
  const colors = useColors();
  const day = useDay();
  const [askReason, setAskReason] = useState(false);
  const { busy, error, run } = useRun(onDone);
  const base = `/admin/bulk-images/review/photos/${p.itemId}`;
  const title = p.pinTitle ?? p.pinhuntId ?? 'Unknown pin';

  return (
    <LiveRow testID={`review-photo-${p.itemId}`}
      thumbs={[{ uri: p.pinImageUrl, label: `Photo on the pin page: ${p.pinTitle ?? p.pinhuntId ?? ''}` }]}
      title={title} onOpen={onOpenPin}
      meta={['eBay', p.publishedAt ? day(p.publishedAt) : null, p.seller].filter(Boolean).join(' · ')}
      detail={<>
        {p.pinhuntId ? <Text style={[liveStyles.meta, { color: colors.homeMuted }]}>{p.pinhuntId}</Text> : null}
        <Listing title={p.listingTitle} url={p.listingUrl} />
        {p.note && p.state !== 'to_review' ? <Text style={[liveStyles.meta, { color: colors.homeMuted }]}>{STATE_LABELS[p.state]} {day(p.reviewedAt)}: {p.note}</Text> : null}
      </>}
      tags={(p.hasEarlierPhoto || !p.live) ? <>
        {p.hasEarlierPhoto && <Tag text="Replaced an earlier photo" color={colors.wanted} />}
        {!p.live && <Tag text={p.state === 'removed' ? 'Taken down' : 'No longer on the pin'} color={colors.homeMuted} />}
      </> : null}
      primary={p.state === 'to_review'
        ? { label: 'Keep', icon: 'check', disabled: busy, onPress: () => run(() => api(`${base}/confirm`, { method: 'POST', body: {} })) }
        : p.state === 'confirmed'
          ? { label: 'Undo', icon: 'rotate-ccw', kind: 'secondary', disabled: busy, onPress: () => run(() => api(`${base}/undo`, { method: 'POST', body: {} })) }
          : null}
      more={p.state === 'to_review' ? [{ label: 'Remove', icon: 'eye-off', kind: 'danger', disabled: busy, onPress: () => setAskReason(true) }] : []}
      hideActions={askReason}>
      {error ? <Text style={[liveStyles.note, { color: colors.destructive }]}>{error}</Text> : null}
      {askReason && (
        <ReasonPicker busy={busy} reasons={PHOTO_REMOVE_REASONS} onCancel={() => setAskReason(false)}
          prompt={`Why is it coming down? ${p.hasEarlierPhoto ? 'The pin goes back to its earlier photo.' : 'The pin will have no photo until someone adds one.'}`}
          onPick={(r) => run(() => api(`${base}/remove`, { method: 'POST', body: { reason: r } }))} />
      )}
    </LiveRow>
  );
}

// ── Waiting to go live ───────────────────────────────────────────────────────

function WaitingTab({ api, onChanged }: { api: Api; onChanged: () => void }) {
  const colors = useColors();
  const router = useRouter();
  const list = usePaged<WaitingPhoto>(async () => {
    const r = await api<{ photos: WaitingPhoto[]; total: number }>('/admin/bulk-images/review/waiting');
    return { items: r.photos, nextOffset: null, total: r.total };
  }, [api]);
  return (
    <View style={{ gap: 12 }}>
      <Text style={[liveStyles.meta, { color: colors.homeMuted }]}>
        Seller photos kept but not on a pin yet. Nothing here goes live until you publish it.
        {list.total !== null && list.total > list.items.length ? ` Showing ${list.items.length} of ${list.total}.` : ''}
      </Text>
      {list.items.map((w) => (
        <WaitingRow key={w.itemId} photo={w} api={api}
          onOpenPin={w.pinhuntId ? () => router.push(`/pin/${w.pinhuntId}` as Href) : undefined}
          onDone={() => { list.drop((x) => x.itemId === w.itemId); onChanged(); }} />
      ))}
      <ListFooter loading={list.loading} nextOffset={null} onMore={() => {}} error={list.error}
        empty={!list.loading && list.items.length === 0 ? 'No seller photos waiting.' : null} />
    </View>
  );
}

function WaitingRow({ photo: w, api, onOpenPin, onDone }: { photo: WaitingPhoto; api: Api; onOpenPin?: () => void; onDone: () => void }) {
  const colors = useColors();
  const day = useDay();
  const [askReplace, setAskReplace] = useState(false);
  const { busy, error, setError, run } = useRun(onDone, (e) => { if ((e as { code?: string }).code === 'has_image') setAskReplace(true); });
  const ready = w.status === 'cleaned';
  const publish = (replaceExisting: boolean) => run(() => api(`/admin/bulk-images/items/${w.itemId}/publish`, { method: 'POST', body: { replaceExisting } }));
  const picture = w.cleanedUrl ?? w.originalUrl;

  return (
    <LiveRow testID={`review-waiting-${w.itemId}`}
      thumbs={[{ uri: picture, label: w.cleanedUrl ? 'Cleaned photo, not published' : 'Seller photo, not cleaned yet' }]}
      title={w.pinTitle ?? w.pinhuntId ?? 'Unknown pin'} onOpen={onOpenPin}
      meta={['eBay', w.confirmedAt ? `kept ${day(w.confirmedAt)}` : null, w.seller].filter(Boolean).join(' · ')}
      detail={<>
        {w.pinhuntId ? <Text style={[liveStyles.meta, { color: colors.homeMuted }]}>{w.pinhuntId}</Text> : null}
        <Listing title={w.listingTitle} url={w.listingUrl} />
      </>}
      tags={<>
        <Tag text={ready ? 'Cleaned, ready' : 'Being cleaned'} color={ready ? colors.owned : colors.homeMuted} />
        {w.pinHasPhoto && <Tag text="Pin already has a photo" color={colors.wanted} />}
      </>}
      primary={{ label: 'Publish', icon: 'upload', disabled: busy || !ready, onPress: () => publish(false) }}
      more={[{ label: 'Reject', icon: 'x', kind: 'danger', disabled: busy, onPress: () => run(() => api(`/admin/bulk-images/items/${w.itemId}/skip`, { method: 'POST', body: {} })) }]}
      hideActions={askReplace}>
      {error ? <Text style={[liveStyles.note, { color: colors.destructive }]}>{error}</Text> : null}
      {askReplace && (
        <View style={liveStyles.wrap}>
          <Btn kind="danger" icon="refresh-cw" label="Replace the pin's photo" disabled={busy} onPress={() => publish(true)} />
          <Btn label="Cancel" disabled={busy} onPress={() => { setAskReplace(false); setError(null); }} />
        </View>
      )}
    </LiveRow>
  );
}

// ── New pins ─────────────────────────────────────────────────────────────────

function PinsTab({ api, summary, onChanged }: { api: Api; summary: ReviewSummary | null; onChanged: () => void }) {
  const colors = useColors();
  const router = useRouter();
  const [state, setState] = useState<ReviewState>('to_review');
  const list = usePaged<ReviewPin>(async (offset) => {
    const r = await api<{ pins: ReviewPin[]; nextOffset: number | null; total: number }>(`/admin/bulk-images/review/pins?state=${state}&offset=${offset}`);
    return { items: r.pins, nextOffset: r.nextOffset, total: r.total };
  }, [api, state]);
  return (
    <View style={{ gap: 12 }}>
      <Text style={[liveStyles.meta, { color: colors.homeMuted }]}>
        Pins created from a seller&apos;s eBay listing. Removing one hides it from the catalogue; collectors who already have it still see it.
      </Text>
      <StateChips state={state} setState={setState} counts={summary ? summary.pins : undefined} />
      {list.items.map((p) => (
        <PinRow key={p.pinId} pin={p} api={api} onOpenPin={() => router.push(`/pin/${p.pinhuntId}` as Href)}
          onDone={() => { list.drop((x) => x.pinId === p.pinId); onChanged(); }} />
      ))}
      <ListFooter loading={list.loading} nextOffset={list.nextOffset} onMore={list.more} error={list.error}
        empty={!list.loading && list.items.length === 0 ? (state === 'to_review' ? 'No new pins left to review.' : `No ${STATE_LABELS[state].toLowerCase()} pins.`) : null} />
    </View>
  );
}

function PinRow({ pin: p, api, onOpenPin, onDone }: { pin: ReviewPin; api: Api; onOpenPin: () => void; onDone: () => void }) {
  const colors = useColors();
  const day = useDay();
  const [askReason, setAskReason] = useState(false);
  const { busy, error, run } = useRun(onDone);
  const base = `/admin/bulk-images/review/pins/${p.pinId}`;
  return (
    <LiveRow testID={`review-pin-${p.pinhuntId}`}
      thumbs={[{ uri: p.imageUrl, label: p.title ?? p.pinhuntId }]}
      title={p.title ?? p.pinhuntId} onOpen={onOpenPin}
      meta={['New pin', `added ${day(p.createdAt)}`, p.collection, p.releaseYear ? String(p.releaseYear) : null].filter(Boolean).join(' · ')}
      detail={<>
        <Text style={[liveStyles.meta, { color: colors.homeMuted }]}>{p.pinhuntId}</Text>
        <Listing title={p.listingTitle} url={p.listingUrl} />
        {p.note && p.state !== 'to_review' ? <Text style={[liveStyles.meta, { color: colors.homeMuted }]}>{STATE_LABELS[p.state]} {day(p.reviewedAt)}: {p.note}</Text> : null}
      </>}
      tags={p.hidden ? <Tag text="Hidden from the catalogue" color={colors.homeMuted} /> : null}
      primary={p.state === 'to_review'
        ? { label: 'Keep', icon: 'check', disabled: busy, onPress: () => run(() => api(`${base}/confirm`, { method: 'POST', body: {} })) }
        : { label: p.state === 'removed' ? 'Undo: show it again' : 'Undo', icon: 'rotate-ccw', kind: 'secondary', disabled: busy,
          onPress: () => run(() => api(`${base}/undo`, { method: 'POST', body: {} })) }}
      more={p.state === 'to_review' ? [{ label: 'Remove', icon: 'eye-off', kind: 'danger', disabled: busy, onPress: () => setAskReason(true) }] : []}
      hideActions={askReason}>
      {error ? <Text style={[liveStyles.note, { color: colors.destructive }]}>{error}</Text> : null}
      {askReason && (
        <ReasonPicker busy={busy} reasons={PIN_REMOVE_REASONS} onCancel={() => setAskReason(false)}
          prompt="Why is it coming out? It is hidden, not deleted, and Undo brings it back."
          onPick={(r) => run(() => api(`${base}/remove`, { method: 'POST', body: { reason: r } }))} />
      )}
    </LiveRow>
  );
}
