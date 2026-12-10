/**
 * Admin Bulk Image Matcher — Seller photos (App Creator only, read only).
 *
 * Every photo the authorised-seller pipeline pulled from eBay listings (or a
 * seller's own files), whether or not it reached the matcher: pick a seller,
 * filter by where the photo got to or by the listing's catalogue check, or
 * search listing titles. Queued photos show their matcher status and open
 * their batch.
 *
 * The full pull lives on staging; on production only the promoted photos
 * are there. API: routes/bulk-images.ts (GET /seller-photos/sellers,
 * /seller-photos). Rules: services/bulkImages/sellerPhotos.ts.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Stack, useRouter, type Href } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { radius } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import { isSafeListingUrl } from '@/utils/safeListingUrl';
import { Btn } from './published';

export const PHOTO_STATUSES = ['discovered', 'stored', 'duplicate', 'queued', 'rejected', 'removed'] as const;
export type PhotoStatus = (typeof PHOTO_STATUSES)[number];
export const CHECKS = ['missing_image', 'has_image', 'ambiguous', 'possible_new_pin', 'not_a_pin', 'unchecked'] as const;
export type Check = (typeof CHECKS)[number];

export interface Seller {
  id: string; name: string; username: string; platform: string; status: string;
  counts: Record<PhotoStatus, number>; total: number;
}
export interface SellerPhoto {
  id: string; status: PhotoStatus; position: number; width: number | null; height: number | null;
  error: string | null; createdAt: string; thumbUrl: string | null;
  listing: { title: string | null; url: string | null; check: Check | null; source: string | null };
  matcher: { itemId: string; batchId: string; status: string; pinhuntId: string | null; pinTitle: string | null } | null;
}
interface Page { total: number; offset: number; nextOffset: number | null; photos: SellerPhoto[] }

export const STATUS_LABEL: Record<PhotoStatus, string> = {
  discovered: 'Found, not downloaded',
  stored: 'Downloaded',
  duplicate: 'Duplicate',
  queued: 'Sent to matcher',
  rejected: 'Rejected',
  removed: 'Gone from listing',
};
const STATUS_CHIP: Record<PhotoStatus, string> = {
  discovered: 'Found', stored: 'Downloaded', duplicate: 'Duplicate', queued: 'In matcher', rejected: 'Rejected', removed: 'Gone',
};
export const CHECK_LABEL: Record<Check, string> = {
  missing_image: 'Pin needs a photo',
  has_image: 'Pin has a photo',
  ambiguous: 'Several possible pins',
  possible_new_pin: 'Possible new pin',
  not_a_pin: 'Not a pin',
  unchecked: 'Not checked',
};
/** The matcher's status for a queued photo, in the matcher's own words. */
export const MATCHER_LABEL: Record<string, string> = {
  uploaded: 'Queued to match', matching: 'Matching', suggested: 'Matched · to review', flagged: 'Flagged',
  unmatched: 'No match', confirmed: 'Confirmed', cleaning: 'Cleaning', cleaned: 'Ready to publish',
  published: 'Published', failed: 'Failed', skipped: 'Skipped',
};

/** The request for one page: only the filters that are set. */
export function photosPath(sellerId: string, f: { status: PhotoStatus | null; check: Check | null; mainOnly: boolean; q: string }, offset = 0): string {
  const p = new URLSearchParams({ seller: sellerId });
  if (f.status) p.set('status', f.status);
  if (f.check) p.set('check', f.check);
  if (f.mainOnly) p.set('main', '1');
  if (f.q.trim().length >= 2) p.set('q', f.q.trim());
  if (offset) p.set('offset', String(offset));
  return `/admin/bulk-images/seller-photos?${p.toString()}`;
}

function useApi() {
  const { session } = useAuth();
  const token = session?.access_token;
  return useCallback(async <T,>(path: string): Promise<T> => {
    const res = await fetch(`${API_BASE}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json().catch(() => ({}));
    if (res.status === 404) throw new Error('The bulk image matcher is not switched on for this server.');
    if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
    return data as T;
  }, [token]);
}

export default function SellerPhotosScreen() {
  const colors = useColors();
  const router = useRouter();
  const api = useApi();
  const [sellers, setSellers] = useState<Seller[] | null>(null);
  const [sellerId, setSellerId] = useState<string | null>(null);
  const [status, setStatus] = useState<PhotoStatus | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [mainOnly, setMainOnly] = useState(false);
  const [query, setQuery] = useState('');
  const [searched, setSearched] = useState('');
  const [page, setPage] = useState<Page | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqId = useRef(0);

  useEffect(() => {
    api<{ sellers: Seller[] }>('/admin/bulk-images/seller-photos/sellers').then((r) => {
      setSellers(r.sellers);
      // The seller with the most photos first.
      const first = [...r.sellers].sort((a, b) => b.total - a.total)[0];
      if (first) setSellerId(first.id);
    }).catch((e) => setError(e instanceof Error ? e.message : 'Could not load sellers.'));
  }, [api]);

  const load = useCallback(async (offset = 0) => {
    if (!sellerId) return;
    const id = ++reqId.current;
    setLoading(true);
    setError(null);
    try {
      const r = await api<Page>(photosPath(sellerId, { status, check, mainOnly, q: searched }, offset));
      if (id !== reqId.current) return; // a newer filter won
      setPage((p) => (offset && p ? { ...r, photos: [...p.photos, ...r.photos] } : r));
    } catch (e) {
      if (id === reqId.current) setError(e instanceof Error ? e.message : 'Could not load photos.');
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [api, sellerId, status, check, mainOnly, searched]);

  useEffect(() => { load(0); }, [load]);

  const seller = sellers?.find((s) => s.id === sellerId) ?? null;

  const chip = (key: string, label: string, on: boolean, onPress: () => void) => (
    <Pressable key={key} onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: on }}
      style={[styles.chip, { borderColor: on ? colors.homeCoral : colors.homeLine, backgroundColor: on ? colors.homeAqua : 'transparent' }]}>
      <Text style={[styles.meta, { color: colors.homeInk, fontFamily: on ? 'Inter_600SemiBold' : 'Inter_400Regular' }]}>{label}</Text>
    </Pressable>
  );

  return (
    <>
      <Stack.Screen options={{ title: 'Seller photos' }} />
      <ScrollView style={{ flex: 1, backgroundColor: colors.homeBackground }} contentContainerStyle={styles.content}>
        <Text style={[styles.lead, { color: colors.homeMuted }]}>
          Every photo the seller pipeline pulled, and where it got to. Read only. The full pull is on staging; production only has the photos that were promoted.
        </Text>

        {sellers === null && !error && <ActivityIndicator color={colors.homeCoral} />}
        {sellers && sellers.length === 0 && <Text style={[styles.meta, { color: colors.homeMuted }]}>No sellers on this server.</Text>}

        {sellers && sellers.length > 0 && (
          <>
            <View style={styles.row}>
              {[...sellers].sort((a, b) => b.total - a.total).map((s) =>
                chip(s.id, `${s.name} ${s.total.toLocaleString()}`, s.id === sellerId, () => setSellerId(s.id)))}
            </View>

            {seller && (
              <View style={styles.row}>
                {chip('all', `All ${seller.total.toLocaleString()}`, status === null, () => setStatus(null))}
                {PHOTO_STATUSES.filter((st) => seller.counts[st] > 0 || st === status).map((st) =>
                  chip(st, `${STATUS_CHIP[st]} ${seller.counts[st].toLocaleString()}`, status === st, () => setStatus(st)))}
              </View>
            )}

            <View style={styles.row}>
              <Text style={[styles.meta, { color: colors.homeMuted }]}>Listing:</Text>
              {chip('any', 'Any', check === null, () => setCheck(null))}
              {CHECKS.map((c) => chip(c, CHECK_LABEL[c], check === c, () => setCheck(c)))}
            </View>

            <View style={styles.row}>
              <TextInput value={query} onChangeText={setQuery} onSubmitEditing={() => setSearched(query)}
                placeholder="Search listing titles" placeholderTextColor={colors.homeMuted} accessibilityLabel="Search listing titles"
                style={[styles.input, { borderColor: colors.homeLine, color: colors.homeInk, backgroundColor: colors.homeSurface }]} />
              <Btn icon="search" label="Search" onPress={() => setSearched(query)} />
              {searched ? <Btn label="Clear" onPress={() => { setQuery(''); setSearched(''); }} /> : null}
              {chip('main', 'Main photo only', mainOnly, () => setMainOnly(!mainOnly))}
            </View>
          </>
        )}

        {error && <Text style={{ color: colors.destructive, fontSize: 13 }}>{error}</Text>}

        {page && (
          <Text style={[styles.meta, { color: colors.homeMuted }]}>
            {page.total.toLocaleString()} photo{page.total === 1 ? '' : 's'}{searched ? ` matching "${searched}"` : ''} · showing {page.photos.length.toLocaleString()}
          </Text>
        )}

        {page && page.photos.length === 0 && !loading && (
          <Text style={[styles.meta, { color: colors.homeMuted }]}>No photos here.</Text>
        )}

        <View style={styles.grid}>
          {page?.photos.map((p) => (
            <PhotoTile key={p.id} photo={p}
              onOpenBatch={(batchId) => router.push(`/admin/bulk-images/${batchId}` as Href)} />
          ))}
        </View>

        {loading && <ActivityIndicator color={colors.homeCoral} />}
        {page?.nextOffset != null && !loading && (
          <Btn label={`Show more (${(page.total - page.photos.length).toLocaleString()} left)`} onPress={() => load(page.nextOffset!)} />
        )}
      </ScrollView>
    </>
  );
}

function PhotoTile({ photo: p, onOpenBatch }: { photo: SellerPhoto; onOpenBatch: (batchId: string) => void }) {
  const colors = useColors();
  const tone = p.status === 'rejected' || p.matcher?.status === 'failed' ? colors.destructive
    : p.status === 'queued' ? (p.matcher?.status === 'published' ? colors.owned : colors.homeCoral)
    : p.status === 'duplicate' || p.status === 'removed' ? colors.homeMuted : colors.homeInk;
  const label = p.status === 'queued' && p.matcher ? (MATCHER_LABEL[p.matcher.status] ?? p.matcher.status) : STATUS_LABEL[p.status];
  const url = p.listing.url;
  return (
    <View style={[styles.tile, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
      <View style={[styles.img, { backgroundColor: colors.homeAqua }]}>
        {p.thumbUrl ? <Image source={{ uri: p.thumbUrl }} style={{ width: '100%', height: '100%' }} resizeMode="cover" /> : null}
        {p.position > 0 && (
          <View style={[styles.pos, { backgroundColor: colors.homeSurface }]}>
            <Text style={{ fontSize: 10, color: colors.homeMuted, fontFamily: 'Inter_500Medium' }}>photo {p.position + 1}</Text>
          </View>
        )}
      </View>
      <View style={styles.statusLine}>
        <View style={[styles.dot, { backgroundColor: tone, marginTop: 4 }]} />
        <Text style={[styles.small, { color: tone, fontFamily: 'Inter_600SemiBold', flex: 1 }]}>
          {p.status === 'queued' ? `Matcher: ${label}` : label}
        </Text>
      </View>
      {p.matcher?.pinhuntId ? (
        <Text style={[styles.small, { color: colors.homeInk }]} numberOfLines={2}>{p.matcher.pinTitle ?? p.matcher.pinhuntId}</Text>
      ) : null}
      <Text style={[styles.small, { color: colors.homeMuted }]} numberOfLines={2}>{p.listing.title ?? 'No listing title'}</Text>
      {p.listing.check && p.listing.check !== 'unchecked' ? (
        <Text style={[styles.small, { color: colors.homeMuted }]}>{CHECK_LABEL[p.listing.check]}</Text>
      ) : null}
      {p.error ? <Text style={[styles.small, { color: colors.destructive }]} numberOfLines={3}>{p.error}</Text> : null}
      <View style={styles.statusRow}>
        {p.matcher ? (
          <Pressable onPress={() => onOpenBatch(p.matcher!.batchId)} accessibilityRole="link" hitSlop={6}>
            <Text style={[styles.small, { color: colors.homeCoral, textDecorationLine: 'underline' }]}>Open batch</Text>
          </Pressable>
        ) : null}
        {url && isSafeListingUrl(url) ? (
          <Pressable onPress={() => (Platform.OS === 'web' ? window.open(url, '_blank', 'noopener') : Linking.openURL(url))} accessibilityRole="link" hitSlop={6}>
            <Text style={[styles.small, { color: colors.homeCoral, textDecorationLine: 'underline' }]}>Listing ↗</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12, paddingBottom: 48, maxWidth: 1100, width: '100%', alignSelf: 'center' },
  lead: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 20 },
  meta: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  small: { fontSize: 11, fontFamily: 'Inter_400Regular', lineHeight: 15 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
  input: { flexGrow: 1, minWidth: 200, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13, fontFamily: 'Inter_400Regular' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  tile: { width: 160, borderWidth: 1, borderRadius: radius.md, padding: 6, gap: 3 },
  img: { width: '100%', aspectRatio: 1, borderRadius: radius.sm, overflow: 'hidden' },
  pos: { position: 'absolute', top: 4, left: 4, borderRadius: 6, paddingHorizontal: 5, paddingVertical: 1 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  // Dot and label on one line; a long label wraps beside the dot.
  statusLine: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
