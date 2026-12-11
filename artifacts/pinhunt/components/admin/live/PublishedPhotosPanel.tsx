/**
 * Live photos → On pin pages → Needs fixing / All (was the "Published
 * photos" screen). App Creator only.
 *
 * Seller photos already live on pin pages, newest first. "Needs fixing"
 * (filter "flagged") shows the ones flagged the same way as the audit query
 * (no crop to the pin, so a backing card or stand is in frame; a box over
 * most of the photo; a pin too small to stay sharp). "All" is for finding the
 * rest by eye, like a crop that clips the pin.
 *
 *   Fix crop / Crop & clean   draw the box on the seller's photo; it is
 *                             cleaned again while the pin keeps the old photo.
 *   Publish new photo         once the new clean is ready: it replaces the old one.
 *   Take down                 the pin goes back to the photo it had before, or
 *                             to none (collectors are asked for the first photo).
 *
 * API: routes/bulk-images.ts (GET /published, POST /items/:id/take-down,
 * /crop, /publish). Rules: services/bulkImages/publishedPhotos.ts.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import { formatDate } from '@/utils/format';
import { useFormatMarket } from '@/hooks/useFormatMarket';
import { CropModal } from '@/components/admin/BulkCropModal';
import { Btn, LiveRow, Tag, liveStyles, type RowAction } from './shared';

type Problem = 'uncropped' | 'wide_box' | 'too_small';
type State = 'live' | 'recleaning' | 'ready' | 'failed';
export type PublishedFilter = 'flagged' | 'all';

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

/**
 * How many matcher photos went live and aren't taken down: GET /published
 * with countOnly=1, which returns just `{ total }` without building a page of
 * photos (an older server ignores countOnly and sends the first page, which
 * also carries `total`). An upper bound on the All list (a pin given another
 * picture since still counts). Null when the server doesn't send it (the
 * count failed there).
 */
export async function fetchPublishedTotal(token: string | undefined): Promise<number | null> {
  const res = await fetch(`${API_BASE}/admin/bulk-images/published?filter=all&countOnly=1`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) return null;
  const body = await res.json().catch(() => ({}));
  return typeof body?.total === 'number' ? body.total : null;
}

export function PublishedPhotosPanel({ filter }: { filter: PublishedFilter }) {
  const colors = useColors();
  const router = useRouter();
  const api = useApi();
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
  useEffect(() => { setPhotos([]); load(0); }, [load]);

  const patch = (id: string, p: Partial<PublishedPhoto> | null) =>
    setPhotos((prev) => (p === null ? prev.filter((x) => x.id !== id) : prev.map((x) => (x.id === id ? { ...x, ...p } : x))));

  return (
    <View style={{ gap: 12 }}>
      {error && <Text style={[liveStyles.note, { color: colors.destructive }]}>{error}</Text>}
      {!loading && !error && photos.length === 0 && (
        <Text style={[liveStyles.note, { color: colors.homeMuted }]}>
          {filter === 'flagged' ? 'Nothing flagged. Switch to All to look through every published photo.' : 'No published photos.'}
        </Text>
      )}
      {photos.map((p) => (
        <PhotoRow key={p.id} photo={p} api={api}
          onOpenPin={() => router.push(`/pin/${p.pinhuntId}` as Href)}
          onCrop={() => setCropping(p)}
          onChanged={(change) => patch(p.id, change)} />
      ))}
      {loading ? <ActivityIndicator style={{ marginTop: 16 }} color={colors.homeCoral} /> : nextOffset !== null && (
        <View style={{ alignSelf: 'center' }}><Btn label="Load more" onPress={() => load(nextOffset)} /></View>
      )}
      {cropping && (
        <CropModal item={cropping} onClose={() => setCropping(null)}
          onDone={() => { patch(cropping.id, { state: 'recleaning', status: 'confirmed' }); setCropping(null); }} />
      )}
    </View>
  );
}

function PhotoRow({ photo: p, api, onOpenPin, onCrop, onChanged }: {
  photo: PublishedPhoto;
  api: ReturnType<typeof useApi>;
  onOpenPin: () => void;
  onCrop: () => void;
  onChanged: (change: Partial<PublishedPhoto> | null) => void;
}) {
  const colors = useColors();
  const market = useFormatMarket();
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
  const cropLabel = p.state === 'live' ? 'Crop & clean again' : 'Crop again';
  const cropAction: RowAction = { label: cropLabel, icon: 'crop', disabled: busy || waiting || !p.originalUrl, onPress: onCrop };
  // One primary action: Fix crop when the audit flagged it, otherwise Open.
  const flagged = p.problems.length > 0;
  const primary: RowAction = flagged
    ? { label: 'Fix crop', icon: 'crop', kind: 'primary', disabled: cropAction.disabled, onPress: onCrop }
    : { label: 'Open', icon: 'external-link', kind: 'secondary', onPress: onOpenPin };
  const more: RowAction[] = [
    ...(p.state === 'ready' ? [{ label: 'Publish new photo', icon: 'upload', kind: 'primary', disabled: busy, onPress: publishNew } as RowAction] : []),
    ...(flagged ? [] : [cropAction]),
    { label: 'Take down', icon: 'eye-off', kind: 'danger', disabled: busy || waiting, onPress: () => setAskReason(true) },
  ];
  // GET /published lists bulk-matcher items only (services/bulkImages/publishedPhotos.ts), so the route is fixed.
  const meta = ['Bulk matcher', p.publishedAt ? formatDate(p.publishedAt, 'short', { market }) : null, p.supplier].filter(Boolean).join(' · ');

  return (
    <LiveRow testID={`published-${p.id}`}
      thumbs={[
        { uri: p.imageUrl, label: `Photo on the pin page now: ${p.pinTitle ?? p.pinhuntId}`, caption: p.cleanedUrl ? 'Now' : undefined },
        ...(p.cleanedUrl ? [{ uri: p.cleanedUrl, label: 'New clean, not published yet', caption: 'New' }] : []),
      ]}
      title={p.pinTitle ?? p.pinhuntId}
      onOpen={onOpenPin}
      meta={meta}
      detail={<Text style={[liveStyles.meta, { color: colors.homeMuted }]}>{p.pinhuntId}{p.hasEarlierPhoto ? ' · replaced an earlier photo' : ''}</Text>}
      issue={flagged ? p.problems.map((k) => PROBLEM_LABELS[k]).join(' · ') : null}
      tags={stateLabel ? <Tag text={stateLabel} color={p.state === 'failed' ? colors.destructive : colors.homeCoral} /> : null}
      primary={done ? null : primary}
      more={done ? [] : more}
      hideActions={askReason}>
      {p.state === 'failed' && p.error ? <Text style={[liveStyles.meta, { color: colors.destructive }]}>{p.error}</Text> : null}
      {error ? <Text style={[liveStyles.note, { color: colors.destructive }]}>{error}</Text> : null}
      {done ? <Text style={[liveStyles.note, { color: colors.owned }]}>{done}</Text> : askReason ? (
        <View style={{ gap: 8 }}>
          <Text style={[liveStyles.note, { color: colors.homeInk }]}>
            Why is it coming down? {p.hasEarlierPhoto ? 'The pin goes back to its earlier photo.' : 'The pin will have no photo until someone adds one.'}
          </Text>
          <View style={liveStyles.wrap}>
            {TAKE_DOWN_REASONS.map((r) => <Btn key={r} label={r} kind="danger" disabled={busy} onPress={() => takeDown(r)} />)}
            <Btn label="Cancel" disabled={busy} onPress={() => setAskReason(false)} />
          </View>
        </View>
      ) : null}
    </LiveRow>
  );
}
