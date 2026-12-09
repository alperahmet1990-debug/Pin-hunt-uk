/**
 * Admin Bulk Image Matcher — Review eBay additions (App Creator only).
 *
 * Everything the eBay seller pipeline added to the catalogue, for the
 * maintainer to look at one by one (9 Dec 2026):
 *
 *   Photos            seller photos live on pin pages. Confirm keeps one and
 *                     takes it out of the queue; Remove takes it down (the pin
 *                     goes back to its earlier photo, or to none).
 *   Waiting to go live seller photos confirmed but never published: publish
 *                     or reject each one (bulk publishing is paused).
 *   New pins          pins made from a seller listing. Confirm keeps one;
 *                     Remove hides it from the catalogue (owners still see it),
 *                     and Undo brings it back.
 *
 * API: routes/bulk-images.ts (/review/*, /items/:id/publish, /items/:id/skip).
 * Rules: services/bulkImages/additionsReview.ts.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Stack, useRouter, type Href } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import { formatDate } from '@/utils/format';
import { useFormatMarket } from '@/hooks/useFormatMarket';
import { Btn } from './published';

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
export interface Summary {
  photos: { to_review: number; confirmed: number; removed: number; waiting: number; bySeller: Record<string, number> };
  pins: { to_review: number; confirmed: number; removed: number };
  bulkAutomationPaused: boolean;
}

const STATE_LABELS: Record<ReviewState, string> = { to_review: 'To review', confirmed: 'Confirmed', removed: 'Removed' };
/** Quick reasons (saved with the decision). */
export const PHOTO_REMOVE_REASONS = ['Wrong pin', 'Backing card or stand', 'Poor quality', 'Not the seller’s photo'];
export const PIN_REMOVE_REASONS = ['Not a real release', 'Duplicate of another pin', 'Details are wrong'];

/** Short dates in the admin's home-market format. */
function useDay() {
  const market = useFormatMarket();
  return (iso: string | null) => (iso ? formatDate(iso, 'short', { market }) : '');
}

function useApi() {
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
type Api = ReturnType<typeof useApi>;

export default function ReviewEbayAdditionsScreen() {
  const colors = useColors();
  const api = useApi();
  const [tab, setTab] = useState<Tab>('photos');
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    try {
      setSummary(await api<Summary>('/admin/bulk-images/review/summary'));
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
    <>
      <Stack.Screen options={{ title: 'Review eBay additions' }} />
      <ScrollView style={{ flex: 1, backgroundColor: colors.homeBackground }} contentContainerStyle={styles.content}>
        <Text style={[styles.lead, { color: colors.homeMuted }]}>
          Everything the eBay seller pipeline added to the catalogue. Confirm what&apos;s right and it leaves the queue;
          remove what isn&apos;t.
        </Text>
        {summary?.bulkAutomationPaused && (
          <View testID="review-paused" style={[styles.notice, { borderColor: colors.homeLine }]}>
            <Feather name="pause-circle" size={14} color={colors.homeMuted} />
            <Text style={[styles.meta, { color: colors.homeInk, flex: 1 }]}>
              Auto-confirm and Publish all are paused. New seller photos wait under Waiting to go live until you publish them.
            </Text>
          </View>
        )}
        {error && <Text style={[styles.note, { color: colors.destructive }]}>{error}</Text>}

        <View style={styles.rowWrap} accessibilityRole="tablist">
          {tabs.map(([key, label, n]) => (
            <Chip key={key} label={n === undefined ? label : `${label} · ${n}`} on={tab === key} onPress={() => setTab(key)} testID={`review-tab-${key}`} />
          ))}
        </View>

        {tab === 'photos' && <PhotosTab api={api} summary={summary} onChanged={loadSummary} />}
        {tab === 'waiting' && <WaitingTab api={api} onChanged={loadSummary} />}
        {tab === 'pins' && <PinsTab api={api} summary={summary} onChanged={loadSummary} />}
      </ScrollView>
    </>
  );
}

function Chip({ label, on, onPress, testID }: { label: string; on: boolean; onPress: () => void; testID?: string }) {
  const colors = useColors();
  return (
    <Pressable testID={testID} onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: on }}
      style={[styles.chip, { borderColor: on ? colors.homeCoral : colors.homeLine, backgroundColor: on ? colors.homeAqua : 'transparent' }]}>
      <Text style={{ color: colors.homeInk, fontFamily: 'Inter_600SemiBold', fontSize: 13 }}>{label}</Text>
    </Pressable>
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
  if (error) return <Text style={[styles.note, { color: colors.destructive }]}>{error}</Text>;
  if (loading) return <ActivityIndicator style={{ marginTop: 16 }} color={colors.homeCoral} />;
  if (empty) return <Text style={[styles.note, { color: colors.homeMuted }]}>{empty}</Text>;
  if (nextOffset === null) return null;
  return (
    <TouchableOpacity onPress={onMore} style={[styles.btn, { borderColor: colors.homeLine, alignSelf: 'center' }]}>
      <Text style={{ color: colors.homeInk, fontFamily: 'Inter_600SemiBold', fontSize: 13 }}>Load more</Text>
    </TouchableOpacity>
  );
}

function StateChips({ state, setState, counts }: { state: ReviewState; setState: (s: ReviewState) => void; counts?: Record<ReviewState, number> }) {
  return (
    <View style={styles.rowWrap}>
      {(Object.keys(STATE_LABELS) as ReviewState[]).map((s) => (
        <Chip key={s} label={counts ? `${STATE_LABELS[s]} · ${counts[s]}` : STATE_LABELS[s]} on={state === s} onPress={() => setState(s)} testID={`review-state-${s}`} />
      ))}
    </View>
  );
}

function Listing({ title, url }: { title: string | null; url: string | null }) {
  const colors = useColors();
  if (!title && !url) return null;
  return (
    <Pressable disabled={!url} onPress={() => url && Linking.openURL(url)} accessibilityRole="link" style={styles.listing}>
      <Feather name="external-link" size={12} color={colors.homeMuted} />
      <Text style={[styles.meta, { color: colors.homeMuted, flex: 1 }]} numberOfLines={2}>{title ?? 'eBay listing'}</Text>
    </Pressable>
  );
}

// ── Photos ───────────────────────────────────────────────────────────────────

function PhotosTab({ api, summary, onChanged }: { api: Api; summary: Summary | null; onChanged: () => void }) {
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
        <View style={styles.rowWrap}>
          <Chip label="All sellers" on={!seller} onPress={() => setSeller(null)} />
          {sellers.map(([name, n]) => <Chip key={name} label={`${name} · ${n}`} on={seller === name} onPress={() => setSeller(name)} />)}
        </View>
      )}
      {list.total !== null && list.total > 0 && (
        <Text style={[styles.meta, { color: colors.homeMuted }]}>{list.total} photo{list.total === 1 ? '' : 's'}, newest first</Text>
      )}
      {list.items.map((p) => (
        <PhotoCard key={p.itemId} photo={p} api={api}
          onOpenPin={() => p.pinhuntId && router.push(`/pin/${p.pinhuntId}` as Href)}
          onDone={() => { list.drop((x) => x.itemId === p.itemId); onChanged(); }} />
      ))}
      <ListFooter loading={list.loading} nextOffset={list.nextOffset} onMore={list.more} error={list.error}
        empty={!list.loading && list.items.length === 0 ? (state === 'to_review' ? 'Nothing left to review here.' : `No ${STATE_LABELS[state].toLowerCase()} photos.`) : null} />
    </View>
  );
}

function PhotoCard({ photo: p, api, onOpenPin, onDone }: { photo: ReviewPhoto; api: Api; onOpenPin: () => void; onDone: () => void }) {
  const colors = useColors();
  const day = useDay();
  const [askReason, setAskReason] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await work(); onDone(); } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong.'); } finally { setBusy(false); }
  };
  const base = `/admin/bulk-images/review/photos/${p.itemId}`;

  return (
    <View testID={`review-photo-${p.itemId}`} style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
      <View style={styles.cardRow}>
        {p.pinImageUrl ? (
          <Image source={{ uri: p.pinImageUrl }} style={[styles.photo, { backgroundColor: colors.homeAqua }]} resizeMode="contain"
            accessibilityLabel={`Photo on the pin page: ${p.pinTitle ?? p.pinhuntId ?? ''}`} />
        ) : (
          <View style={[styles.photo, styles.noPhoto, { backgroundColor: colors.homeAqua }]}><Feather name="image" size={20} color={colors.homeMuted} /></View>
        )}
        <View style={{ flex: 1, gap: 4 }}>
          <Pressable onPress={onOpenPin} accessibilityRole="link">
            <Text style={[styles.h3, { color: colors.homeInk }]} numberOfLines={2}>{p.pinTitle ?? p.pinhuntId ?? 'Unknown pin'}</Text>
          </Pressable>
          <Text style={[styles.meta, { color: colors.homeMuted }]}>
            {[p.pinhuntId, p.seller, p.publishedAt ? `published ${day(p.publishedAt)}` : null].filter(Boolean).join(' · ')}
          </Text>
          <Listing title={p.listingTitle} url={p.listingUrl} />
          {(p.hasEarlierPhoto || !p.live) && (
            <View style={styles.rowWrap}>
              {p.hasEarlierPhoto && <Tag text="Replaced an earlier photo" color={colors.wanted} />}
              {!p.live && <Tag text={p.state === 'removed' ? 'Taken down' : 'No longer on the pin'} color={colors.homeMuted} />}
            </View>
          )}
          {p.note && p.state !== 'to_review' && <Text style={[styles.meta, { color: colors.homeMuted }]}>{STATE_LABELS[p.state]} {day(p.reviewedAt)}: {p.note}</Text>}
        </View>
      </View>
      {error && <Text style={[styles.note, { color: colors.destructive }]}>{error}</Text>}
      {p.state === 'to_review' && (askReason ? (
        <View style={{ gap: 8 }}>
          <Text style={[styles.note, { color: colors.homeInk }]}>
            Why is it coming down? {p.hasEarlierPhoto ? 'The pin goes back to its earlier photo.' : 'The pin will have no photo until someone adds one.'}
          </Text>
          <View style={styles.rowWrap}>
            {PHOTO_REMOVE_REASONS.map((r) => (
              <Btn key={r} label={r} kind="danger" disabled={busy} onPress={() => run(() => api(`${base}/remove`, { method: 'POST', body: { reason: r } }))} />
            ))}
            <Btn label="Cancel" disabled={busy} onPress={() => setAskReason(false)} />
          </View>
        </View>
      ) : (
        <View style={styles.rowWrap}>
          <Btn kind="primary" icon="check" label="Confirm" disabled={busy} onPress={() => run(() => api(`${base}/confirm`, { method: 'POST', body: {} }))} />
          <Btn icon="eye-off" label="Remove" kind="danger" disabled={busy} onPress={() => setAskReason(true)} />
        </View>
      ))}
      {p.state === 'confirmed' && (
        <View style={styles.rowWrap}>
          <Btn icon="rotate-ccw" label="Undo" disabled={busy} onPress={() => run(() => api(`/admin/bulk-images/review/photos/${p.itemId}/undo`, { method: 'POST', body: {} }))} />
        </View>
      )}
    </View>
  );
}

function Tag({ text, color }: { text: string; color: string }) {
  return (
    <View style={[styles.tag, { borderColor: color }]}>
      <Text style={[styles.tagText, { color }]}>{text}</Text>
    </View>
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
      <Text style={[styles.meta, { color: colors.homeMuted }]}>
        Seller photos confirmed but not on a pin yet. Nothing here goes live until you publish it.
        {list.total !== null && list.total > list.items.length ? ` Showing ${list.items.length} of ${list.total}.` : ''}
      </Text>
      {list.items.map((w) => (
        <WaitingCard key={w.itemId} photo={w} api={api}
          onOpenPin={() => w.pinhuntId && router.push(`/pin/${w.pinhuntId}` as Href)}
          onDone={() => { list.drop((x) => x.itemId === w.itemId); onChanged(); }} />
      ))}
      <ListFooter loading={list.loading} nextOffset={null} onMore={() => {}} error={list.error}
        empty={!list.loading && list.items.length === 0 ? 'No seller photos waiting.' : null} />
    </View>
  );
}

function WaitingCard({ photo: w, api, onOpenPin, onDone }: { photo: WaitingPhoto; api: Api; onOpenPin: () => void; onDone: () => void }) {
  const colors = useColors();
  const day = useDay();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [askReplace, setAskReplace] = useState(false);
  const ready = w.status === 'cleaned';
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await work(); onDone(); } catch (e) {
      if ((e as { code?: string }).code === 'has_image') setAskReplace(true);
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally { setBusy(false); }
  };
  const publish = (replaceExisting: boolean) => run(() => api(`/admin/bulk-images/items/${w.itemId}/publish`, { method: 'POST', body: { replaceExisting } }));
  const picture = w.cleanedUrl ?? w.originalUrl;

  return (
    <View testID={`review-waiting-${w.itemId}`} style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
      <View style={styles.cardRow}>
        {picture ? (
          <Image source={{ uri: picture }} style={[styles.photo, { backgroundColor: colors.homeAqua }]} resizeMode="contain"
            accessibilityLabel={w.cleanedUrl ? 'Cleaned photo, not published' : 'Seller photo, not cleaned yet'} />
        ) : <View style={[styles.photo, styles.noPhoto, { backgroundColor: colors.homeAqua }]}><Feather name="image" size={20} color={colors.homeMuted} /></View>}
        <View style={{ flex: 1, gap: 4 }}>
          <Pressable onPress={onOpenPin} accessibilityRole="link">
            <Text style={[styles.h3, { color: colors.homeInk }]} numberOfLines={2}>{w.pinTitle ?? w.pinhuntId ?? 'Unknown pin'}</Text>
          </Pressable>
          <Text style={[styles.meta, { color: colors.homeMuted }]}>{[w.pinhuntId, w.seller, w.confirmedAt ? `confirmed ${day(w.confirmedAt)}` : null].filter(Boolean).join(' · ')}</Text>
          <Listing title={w.listingTitle} url={w.listingUrl} />
          <View style={styles.rowWrap}>
            <Tag text={ready ? 'Cleaned, ready' : 'Being cleaned'} color={ready ? colors.owned : colors.homeMuted} />
            {w.pinHasPhoto && <Tag text="Pin already has a photo" color={colors.wanted} />}
          </View>
        </View>
      </View>
      {error && <Text style={[styles.note, { color: colors.destructive }]}>{error}</Text>}
      <View style={styles.rowWrap}>
        {askReplace ? (
          <>
            <Btn kind="danger" icon="refresh-cw" label="Replace the pin's photo" disabled={busy} onPress={() => publish(true)} />
            <Btn label="Cancel" disabled={busy} onPress={() => { setAskReplace(false); setError(null); }} />
          </>
        ) : (
          <>
            <Btn kind="primary" icon="upload" label="Publish" disabled={busy || !ready} onPress={() => publish(false)} />
            <Btn icon="x" label="Reject" kind="danger" disabled={busy} onPress={() => run(() => api(`/admin/bulk-images/items/${w.itemId}/skip`, { method: 'POST', body: {} }))} />
          </>
        )}
      </View>
    </View>
  );
}

// ── New pins ─────────────────────────────────────────────────────────────────

function PinsTab({ api, summary, onChanged }: { api: Api; summary: Summary | null; onChanged: () => void }) {
  const colors = useColors();
  const router = useRouter();
  const [state, setState] = useState<ReviewState>('to_review');
  const list = usePaged<ReviewPin>(async (offset) => {
    const r = await api<{ pins: ReviewPin[]; nextOffset: number | null; total: number }>(`/admin/bulk-images/review/pins?state=${state}&offset=${offset}`);
    return { items: r.pins, nextOffset: r.nextOffset, total: r.total };
  }, [api, state]);
  return (
    <View style={{ gap: 12 }}>
      <Text style={[styles.meta, { color: colors.homeMuted }]}>
        Pins created from a seller&apos;s eBay listing. Removing one hides it from the catalogue; collectors who already have it still see it.
      </Text>
      <StateChips state={state} setState={setState} counts={summary ? summary.pins : undefined} />
      {list.items.map((p) => (
        <PinCard key={p.pinId} pin={p} api={api} onOpenPin={() => router.push(`/pin/${p.pinhuntId}` as Href)}
          onDone={() => { list.drop((x) => x.pinId === p.pinId); onChanged(); }} />
      ))}
      <ListFooter loading={list.loading} nextOffset={list.nextOffset} onMore={list.more} error={list.error}
        empty={!list.loading && list.items.length === 0 ? (state === 'to_review' ? 'No new pins left to review.' : `No ${STATE_LABELS[state].toLowerCase()} pins.`) : null} />
    </View>
  );
}

function PinCard({ pin: p, api, onOpenPin, onDone }: { pin: ReviewPin; api: Api; onOpenPin: () => void; onDone: () => void }) {
  const colors = useColors();
  const day = useDay();
  const [askReason, setAskReason] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try { await work(); onDone(); } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong.'); } finally { setBusy(false); }
  };
  const base = `/admin/bulk-images/review/pins/${p.pinId}`;
  return (
    <View testID={`review-pin-${p.pinhuntId}`} style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
      <View style={styles.cardRow}>
        {p.imageUrl ? (
          <Image source={{ uri: p.imageUrl }} style={[styles.photo, { backgroundColor: colors.homeAqua }]} resizeMode="contain" accessibilityLabel={p.title ?? p.pinhuntId} />
        ) : <View style={[styles.photo, styles.noPhoto, { backgroundColor: colors.homeAqua }]}><Feather name="image" size={20} color={colors.homeMuted} /></View>}
        <View style={{ flex: 1, gap: 4 }}>
          <Pressable onPress={onOpenPin} accessibilityRole="link">
            <Text style={[styles.h3, { color: colors.homeInk }]} numberOfLines={2}>{p.title ?? p.pinhuntId}</Text>
          </Pressable>
          <Text style={[styles.meta, { color: colors.homeMuted }]}>
            {[p.pinhuntId, p.collection, p.releaseYear ? String(p.releaseYear) : null, `added ${day(p.createdAt)}`].filter(Boolean).join(' · ')}
          </Text>
          <Listing title={p.listingTitle} url={p.listingUrl} />
          {p.hidden && <View style={styles.rowWrap}><Tag text="Hidden from the catalogue" color={colors.homeMuted} /></View>}
          {p.note && p.state !== 'to_review' && <Text style={[styles.meta, { color: colors.homeMuted }]}>{STATE_LABELS[p.state]} {day(p.reviewedAt)}: {p.note}</Text>}
        </View>
      </View>
      {error && <Text style={[styles.note, { color: colors.destructive }]}>{error}</Text>}
      {p.state === 'to_review' ? (askReason ? (
        <View style={{ gap: 8 }}>
          <Text style={[styles.note, { color: colors.homeInk }]}>Why is it coming out? It is hidden, not deleted, and Undo brings it back.</Text>
          <View style={styles.rowWrap}>
            {PIN_REMOVE_REASONS.map((r) => (
              <Btn key={r} label={r} kind="danger" disabled={busy} onPress={() => run(() => api(`${base}/remove`, { method: 'POST', body: { reason: r } }))} />
            ))}
            <Btn label="Cancel" disabled={busy} onPress={() => setAskReason(false)} />
          </View>
        </View>
      ) : (
        <View style={styles.rowWrap}>
          <Btn kind="primary" icon="check" label="Confirm" disabled={busy} onPress={() => run(() => api(`${base}/confirm`, { method: 'POST', body: {} }))} />
          <Btn icon="eye-off" label="Remove" kind="danger" disabled={busy} onPress={() => setAskReason(true)} />
        </View>
      )) : (
        <View style={styles.rowWrap}>
          <Btn icon="rotate-ccw" label={p.state === 'removed' ? 'Undo: show it again' : 'Undo'} disabled={busy}
            onPress={() => run(() => api(`/admin/bulk-images/review/pins/${p.pinId}/undo`, { method: 'POST', body: {} }))} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12, paddingBottom: Platform.OS === 'web' ? 32 : 48, maxWidth: 900, width: '100%', alignSelf: 'center' },
  lead: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 20 },
  note: { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18 },
  meta: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  h3: { fontSize: 16, fontFamily: 'Inter_600SemiBold' },
  card: { borderWidth: 1, borderRadius: radius.lg, padding: 14, gap: 10 },
  cardRow: { flexDirection: 'row', gap: 12 },
  photo: { width: 96, height: 96, borderRadius: 10 },
  noPhoto: { alignItems: 'center', justifyContent: 'center' },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  tag: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  tagText: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 10, padding: 10 },
  listing: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  btn: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 9 },
});
