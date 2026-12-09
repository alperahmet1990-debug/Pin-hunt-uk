/**
 * Admin Bulk Image Matcher — published photos (App Creator only).
 *
 * Seller photos already live on pin pages, newest first. "Needs fixing"
 * shows the ones flagged the same way as the audit query (no crop to the pin,
 * so a backing card or stand is in frame; a box over most of the photo; a pin
 * too small to stay sharp). "All" is for finding the rest by eye, like a crop
 * that clips the pin.
 *
 *   Take down          the pin goes back to the photo it had before, or to
 *                      none (collectors are asked for the first photo).
 *   Crop & clean       draw the box on the seller's photo; it is cleaned again
 *                      while the pin keeps the old photo.
 *   Publish new photo  once the new clean is ready: it replaces the old one.
 *
 * API: routes/bulk-images.ts (GET /published, POST /items/:id/take-down,
 * /crop, /publish). Rules: services/bulkImages/publishedPhotos.ts.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Stack, useRouter, type Href } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius } from '@/constants/theme';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import { CropModal } from '@/components/admin/BulkCropModal';

type Problem = 'uncropped' | 'wide_box' | 'too_small';
type State = 'live' | 'recleaning' | 'ready' | 'failed';

export interface PublishedPhoto {
  id: string;
  batchId: string;
  status: string;
  state: State;
  error: string | null;
  problems: Problem[];
  pinhuntId: string;
  pinTitle: string | null;
  supplier: string | null;
  imageUrl: string;
  originalUrl: string | null;
  cleanedUrl: string | null;
  pixian_calls: number;
  hasEarlierPhoto: boolean;
  publishedAt: string | null;
}

export const PROBLEM_LABELS: Record<Problem, string> = {
  uncropped: 'Card or stand in frame',
  wide_box: 'Crop takes in the card',
  too_small: 'Too small, looks soft',
};

/** Quick reasons for taking a photo down (saved on the photo's notes). */
export const TAKE_DOWN_REASONS = ['Backing card or stand', 'Pin cut off', 'Soft or blurry', 'Wrong pin'];

const STATE_LABELS: Record<State, string | null> = {
  live: null,
  recleaning: 'Cleaning again…',
  ready: 'New photo ready',
  failed: 'Clean-up failed',
};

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
    if (res.status === 404 && path.startsWith('/admin/bulk-images/published')) {
      throw new Error('The bulk image matcher is not switched on for this server.');
    }
    if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
    return data as T;
  }, [token]);
}

export default function PublishedPhotosScreen() {
  const colors = useColors();
  const router = useRouter();
  const api = useApi();
  const [filter, setFilter] = useState<'flagged' | 'all'>('flagged');
  const [photos, setPhotos] = useState<PublishedPhoto[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cropping, setCropping] = useState<PublishedPhoto | null>(null);

  const load = useCallback(async (offset = 0) => {
    setLoading(true);
    setError(null);
    try {
      const data = await api<{ photos: PublishedPhoto[]; nextOffset: number | null }>(
        `/admin/bulk-images/published?filter=${filter}&offset=${offset}`);
      setPhotos((prev) => (offset === 0 ? data.photos : [...prev, ...data.photos]));
      setNextOffset(data.nextOffset);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load published photos.');
    } finally {
      setLoading(false);
    }
  }, [api, filter]);
  useEffect(() => { load(0); }, [load]);

  const patch = (id: string, p: Partial<PublishedPhoto> | null) =>
    setPhotos((prev) => (p === null ? prev.filter((x) => x.id !== id) : prev.map((x) => (x.id === id ? { ...x, ...p } : x))));

  return (
    <>
      <Stack.Screen options={{ title: 'Published photos' }} />
      <ScrollView style={{ flex: 1, backgroundColor: colors.homeBackground }} contentContainerStyle={styles.content}>
        <Text style={[styles.lead, { color: colors.homeMuted }]}>
          Seller photos live on pin pages. Take down the bad ones, or crop to the pin and clean again: the pin keeps
          its photo until you publish the new one.
        </Text>
        <View style={styles.rowWrap}>
          {([['flagged', 'Needs fixing'], ['all', 'All']] as const).map(([key, label]) => {
            const on = filter === key;
            return (
              <Pressable key={key} onPress={() => setFilter(key)} accessibilityRole="button" accessibilityState={{ selected: on }}
                style={[styles.chip, { borderColor: on ? colors.homeCoral : colors.homeLine, backgroundColor: on ? colors.homeAqua : 'transparent' }]}>
                <Text style={{ color: colors.homeInk, fontFamily: 'Inter_600SemiBold', fontSize: 13 }}>{label}</Text>
              </Pressable>
            );
          })}
        </View>

        {error && <Text style={[styles.note, { color: colors.destructive }]}>{error}</Text>}
        {!loading && !error && photos.length === 0 && (
          <Text style={[styles.note, { color: colors.homeMuted }]}>
            {filter === 'flagged' ? 'Nothing flagged. Switch to All to look through every published photo.' : 'No published photos.'}
          </Text>
        )}
        {photos.map((p) => (
          <PhotoCard key={p.id} photo={p} api={api}
            onOpenPin={() => router.push(`/pin/${p.pinhuntId}` as Href)}
            onCrop={() => setCropping(p)}
            onChanged={(change) => patch(p.id, change)} />
        ))}
        {loading ? <ActivityIndicator style={{ marginTop: 16 }} color={colors.homeCoral} /> : nextOffset !== null && (
          <TouchableOpacity onPress={() => load(nextOffset)} style={[styles.btn, { borderColor: colors.homeLine, alignSelf: 'center' }]}>
            <Text style={{ color: colors.homeInk, fontFamily: 'Inter_600SemiBold', fontSize: 13 }}>Load more</Text>
          </TouchableOpacity>
        )}
      </ScrollView>
      {cropping && (
        <CropModal item={cropping} onClose={() => setCropping(null)}
          onDone={() => { patch(cropping.id, { state: 'recleaning', status: 'confirmed' }); setCropping(null); }} />
      )}
    </>
  );
}

function PhotoCard({ photo: p, api, onOpenPin, onCrop, onChanged }: {
  photo: PublishedPhoto;
  api: ReturnType<typeof useApi>;
  onOpenPin: () => void;
  onCrop: () => void;
  onChanged: (change: Partial<PublishedPhoto> | null) => void;
}) {
  const colors = useColors();
  const [askReason, setAskReason] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong.'); } finally { setBusy(false); }
  };

  const takeDown = (reason: string) => run(async () => {
    const res = await api<{ restoredImageUrl: string | null }>(`/admin/bulk-images/items/${p.id}/take-down`, { method: 'POST', body: { reason } });
    setAskReason(false);
    setDone(res.restoredImageUrl ? 'Taken down. The pin shows its earlier photo again.' : 'Taken down. The pin has no photo now.');
  });

  const publishNew = () => run(async () => {
    const res = await api<{ publicUrl: string }>(`/admin/bulk-images/items/${p.id}/publish`, { method: 'POST', body: {} });
    onChanged({ state: 'live', status: 'published', imageUrl: res.publicUrl, cleanedUrl: null, problems: [] });
  });

  const stateLabel = STATE_LABELS[p.state];
  const waiting = p.state === 'recleaning';

  return (
    <View testID={`published-${p.id}`} style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
      <View style={styles.photos}>
        <View style={styles.photoCol}>
          <Image source={{ uri: p.imageUrl }} style={[styles.photo, { backgroundColor: colors.homeAqua }]} resizeMode="contain"
            accessibilityLabel={`Photo on the pin page now: ${p.pinTitle ?? p.pinhuntId}`} />
          <Text style={[styles.meta, { color: colors.homeMuted }]}>On the pin now</Text>
        </View>
        {p.cleanedUrl && (
          <View style={styles.photoCol}>
            <Image source={{ uri: p.cleanedUrl }} style={[styles.photo, { backgroundColor: colors.homeAqua }]} resizeMode="contain"
              accessibilityLabel="New clean, not published yet" />
            <Text style={[styles.meta, { color: colors.homeMuted }]}>New, not live yet</Text>
          </View>
        )}
      </View>

      <Pressable onPress={onOpenPin} accessibilityRole="link">
        <Text style={[styles.h3, { color: colors.homeInk }]} numberOfLines={2}>{p.pinTitle ?? p.pinhuntId}</Text>
      </Pressable>
      <Text style={[styles.meta, { color: colors.homeMuted }]}>
        {p.pinhuntId}{p.supplier ? ` · ${p.supplier}` : ''}{p.hasEarlierPhoto ? ' · replaced an earlier photo' : ''}
      </Text>

      {(p.problems.length > 0 || stateLabel) && (
        <View style={styles.rowWrap}>
          {p.problems.map((k) => (
            <View key={k} style={[styles.tag, { borderColor: colors.wanted }]}>
              <Text style={[styles.tagText, { color: colors.wanted }]}>{PROBLEM_LABELS[k]}</Text>
            </View>
          ))}
          {stateLabel && (
            <View style={[styles.tag, { borderColor: p.state === 'failed' ? colors.destructive : colors.homeCoral }]}>
              <Text style={[styles.tagText, { color: p.state === 'failed' ? colors.destructive : colors.homeCoral }]}>{stateLabel}</Text>
            </View>
          )}
        </View>
      )}
      {p.state === 'failed' && p.error && <Text style={[styles.meta, { color: colors.destructive }]}>{p.error}</Text>}
      {error && <Text style={[styles.note, { color: colors.destructive }]}>{error}</Text>}

      {done ? (
        <Text style={[styles.note, { color: colors.owned }]}>{done}</Text>
      ) : askReason ? (
        <View style={{ gap: 8 }}>
          <Text style={[styles.note, { color: colors.homeInk }]}>
            Why is it coming down? {p.hasEarlierPhoto ? 'The pin goes back to its earlier photo.' : 'The pin will have no photo until someone adds one.'}
          </Text>
          <View style={styles.rowWrap}>
            {TAKE_DOWN_REASONS.map((r) => <Btn key={r} label={r} kind="danger" disabled={busy} onPress={() => takeDown(r)} />)}
            <Btn label="Cancel" disabled={busy} onPress={() => setAskReason(false)} />
          </View>
        </View>
      ) : (
        <View style={styles.rowWrap}>
          {p.state === 'ready' && <Btn kind="primary" icon="upload" label="Publish new photo" disabled={busy} onPress={publishNew} />}
          <Btn icon="crop" label={p.state === 'live' ? 'Crop & clean again' : 'Crop again'} disabled={busy || waiting || !p.originalUrl} onPress={onCrop} />
          <Btn icon="eye-off" label="Take down" kind="danger" disabled={busy || waiting} onPress={() => setAskReason(true)} />
        </View>
      )}
    </View>
  );
}

export function Btn({ label, onPress, kind = 'secondary', disabled, icon }: {
  label: string; onPress: () => void; kind?: 'primary' | 'secondary' | 'danger'; disabled?: boolean;
  icon?: React.ComponentProps<typeof Feather>['name'];
}) {
  const colors = useColors();
  const bg = kind === 'primary' ? colors.homeCoral : 'transparent';
  const fg = kind === 'primary' ? colors.homeSurface : kind === 'danger' ? colors.destructive : colors.homeInk;
  const border = kind === 'primary' ? colors.homeCoral : kind === 'danger' ? colors.destructive : colors.homeLine;
  return (
    <TouchableOpacity onPress={onPress} disabled={disabled} accessibilityRole="button"
      style={[styles.btn, { backgroundColor: bg, borderColor: border, opacity: disabled ? 0.5 : 1 }]}>
      {icon && <Feather name={icon} size={14} color={fg} />}
      <Text style={{ color: fg, fontFamily: 'Inter_600SemiBold', fontSize: 13 }}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12, paddingBottom: Platform.OS === 'web' ? 32 : 48, maxWidth: 900, width: '100%', alignSelf: 'center' },
  lead: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 20 },
  note: { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18 },
  meta: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  h3: { fontSize: 16, fontFamily: 'Inter_600SemiBold' },
  card: { borderWidth: 1, borderRadius: radius.lg, padding: 14, gap: 8 },
  photos: { flexDirection: 'row', gap: 10 },
  photoCol: { flex: 1, maxWidth: 140, gap: 4, alignItems: 'center' },
  photo: { width: '100%', aspectRatio: 1, borderRadius: 10 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  tag: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  tagText: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  btn: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 9 },
});
