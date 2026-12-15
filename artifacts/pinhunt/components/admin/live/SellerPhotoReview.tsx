/**
 * Live photos → eBay, to check → Photos, by seller (#1062). App Creator only.
 *
 *   Seller list   one row per seller: "N to check · N kept · N removed", a
 *                 progress bar and a few photos still to check. Most left
 *                 to check first.
 *   Seller grid   that seller's photos as large tiles (2 columns on a phone,
 *                 more on iPad/web), To check / Kept / Removed. "Select"
 *                 ticks tiles and "Keep N" keeps them in one call. Waiting
 *                 to go live lists the seller's kept photos that are not on
 *                 a pin yet, with Publish / Reject, so every photo from one
 *                 seller is in one place.
 *   Large view    the seller photo beside the pin's earlier photo (when it
 *                 had one), title, set · year, the listing. Keep is one tap;
 *                 Remove is one tap plus a reason. The next photo opens.
 *                 Swipe or ←/→ for next/previous. Keys: K, R then 1–4, U.
 *
 * Every decision shows "N kept · Undo" / "1 removed · Undo" for 6 s
 * (useUndoableAction): a Keep is saved at once and Undo takes it back on the
 * server (/review/photos/:id/undo); a Remove is held until the bar goes, so
 * Undo just never sends it and the photo never leaves its pin. Photos stay
 * live while they are being checked; only Remove takes one down.
 *
 * API: routes/bulk-images.ts /review/sellers, /review/photos,
 * /review/photos/confirm-many, /review/photos/:id/remove, /review/photos/:id/undo.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Image, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useRouter, type Href } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { radius } from '@/constants/theme';
import { isSafeListingUrl } from '@/utils/safeListingUrl';
import { openListingUrl } from '@/utils/openListingUrl';
import { prefetchImages, useApi, useUndoableAction, type UndoState } from '@/components/admin/bulkMatcher';
import { BulkUndoBar } from '@/components/admin/BulkUndoBar';
import { Btn, FilterChip, MIN_TOUCH, linkHitSlop, liveStyles } from './shared';
import { gridLayout, PHOTO_REMOVE_REASONS, sellerCounts, sellerName, sellerProgress, sellerQuery, sellerTestId, TILE_GAP, viewerKey, type SellerRow } from './sellerReview';
import type { ReviewPhoto, ReviewState } from './EbayReviewPanel';

export interface SellerPhoto extends ReviewPhoto {
  /** The seller photo itself: the pin's photo while live, a signed link once it is off the pin. */
  photoUrl: string | null;
  /** The pin's photo before this one went live, if it had one. */
  earlierImageUrl: string | null;
  pinSet: string | null;
  pinYear: number | null;
}

type Api = ReturnType<typeof useApi>;
interface Page { photos: SellerPhoto[]; nextOffset: number | null; total: number }

const STATES: Array<[ReviewState, string, keyof Pick<SellerRow, 'to_review' | 'confirmed' | 'removed'>]> = [
  ['to_review', 'To check', 'to_review'], ['confirmed', 'Kept', 'confirmed'], ['removed', 'Removed', 'removed'],
];
/** What the seller page shows: photos on pins in a review state, or those waiting to go live. */
type GridState = ReviewState | 'waiting';
/** Draws one seller's photos waiting to go live (EbayReviewPanel's waiting list, filtered to the seller). */
export type RenderWaiting = (seller: string | null, onChanged: () => void) => React.ReactNode;
const base = '/admin/bulk-images/review/photos';
const message = (e: unknown) => (e instanceof Error ? e.message : 'failed');
const titleOf = (p: Pick<ReviewPhoto, 'pinTitle' | 'pinhuntId'>) => p.pinTitle ?? p.pinhuntId ?? 'Unknown pin';

export function SellerPhotoReview({ onChanged, renderWaiting }: { onChanged: () => void; renderWaiting?: RenderWaiting }) {
  const colors = useColors();
  const api = useApi();
  const undo = useUndoableAction();
  const [sellers, setSellers] = useState<SellerRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ seller: string | null } | null>(null);

  const loadSellers = useCallback(async () => {
    try {
      const r = await api<{ sellers: SellerRow[] }>('/admin/bulk-images/review/sellers');
      setSellers(r.sellers ?? []);
      setError(null);
    } catch (e) {
      setError(`Couldn't load the sellers (${message(e)}).`);
    }
  }, [api]);
  useEffect(() => { loadSellers(); }, [loadSellers]);
  const changed = useCallback(() => { loadSellers(); onChanged(); }, [loadSellers, onChanged]);

  const row = open ? sellers?.find((s) => s.seller === open.seller) ?? { seller: open.seller, to_review: 0, confirmed: 0, removed: 0, waiting: 0, samples: [] } : null;

  return (
    <View style={{ gap: 12 }}>
      {error && <Text style={[liveStyles.note, { color: colors.destructive }]}>{error}</Text>}
      {row ? (
        <SellerGrid key={sellerTestId(row.seller)} row={row} api={api} undo={undo}
          onBack={() => setOpen(null)} onChanged={changed} renderWaiting={renderWaiting} />
      ) : (
        <>
          <BulkUndoBar undo={undo} label={undoLabelFor(undo)} />
          <SellerList sellers={sellers} onOpen={setOpen} />
        </>
      )}
    </View>
  );
}

// ── Seller list ──────────────────────────────────────────────────────────────

function SellerList({ sellers, onOpen }: { sellers: SellerRow[] | null; onOpen: (open: { seller: string | null }) => void }) {
  const colors = useColors();
  if (!sellers) return <ActivityIndicator style={{ marginTop: 16 }} color={colors.homeCoral} />;
  if (!sellers.length) return <Text style={[liveStyles.note, { color: colors.homeMuted }]}>No seller photos yet.</Text>;
  return (
    <View style={{ gap: 10 }}>
      <Text style={[liveStyles.meta, { color: colors.homeMuted }]}>
        Photos stay on their pins while you check them. Only Remove takes one down.
      </Text>
      {sellers.map((s) => {
        const done = sellerProgress(s);
        return (
          <Pressable key={sellerTestId(s.seller)} testID={`seller-row-${sellerTestId(s.seller)}`} onPress={() => onOpen({ seller: s.seller })}
            accessibilityRole="button" accessibilityLabel={`${sellerName(s.seller)}: ${sellerCounts(s)}`}
            style={[styles.sellerRow, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
            <View style={styles.sellerHead}>
              <Text style={[styles.sellerName, { color: colors.homeInk }]} numberOfLines={1}>{sellerName(s.seller)}</Text>
              <Feather name="chevron-right" size={18} color={colors.homeMuted} />
            </View>
            <Text style={[liveStyles.meta, { color: colors.homeMuted }]}>{sellerCounts(s)}</Text>
            <View testID={`seller-progress-${sellerTestId(s.seller)}`} style={[styles.track, { backgroundColor: colors.homeAqua }]}
              accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(done * 100) }}>
              <View style={[styles.fill, { width: `${Math.round(done * 100)}%`, backgroundColor: colors.owned }]} />
            </View>
            {s.samples.length > 0 && (
              <View style={styles.samples} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                {s.samples.map((uri, i) => (
                  <Image key={i} source={{ uri }} style={[styles.sample, { backgroundColor: colors.homeAqua }]} resizeMode="cover" />
                ))}
              </View>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

// ── Seller grid ──────────────────────────────────────────────────────────────

function SellerGrid({ row, api, undo, onBack, onChanged, renderWaiting }: {
  row: SellerRow; api: Api; undo: UndoState; onBack: () => void; onChanged: () => void; renderWaiting?: RenderWaiting;
}) {
  const colors = useColors();
  // A seller with nothing on pins left to check but photos waiting opens on those.
  const [grid, setState] = useState<GridState>(() => (renderWaiting && !row.to_review && row.waiting ? 'waiting' : 'to_review'));
  const waitingOpen = grid === 'waiting';
  /** The review state the photo grid loads (unused while Waiting to go live is open). */
  const state: ReviewState = grid === 'waiting' ? 'to_review' : grid;
  const [items, setItems] = useState<SellerPhoto[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [width, setWidth] = useState(0);
  const [selecting, setSelecting] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  const [viewing, setViewing] = useState<number | null>(null);
  /** The next page, fetched (and its pictures warmed) before it is asked for. */
  const ahead = useRef<{ offset: number; page: Promise<Page> } | null>(null);

  const url = useCallback((offset: number) =>
    `${base}?state=${state}&${sellerQuery(row.seller)}&offset=${offset}`, [state, row.seller]);

  const prefetch = useCallback((offset: number | null) => {
    if (offset === null) { ahead.current = null; return; }
    const page = api<Page>(url(offset));
    page.then((p) => prefetchImages(p.photos.flatMap((x) => [x.photoUrl, x.earlierImageUrl]))).catch(() => {});
    ahead.current = { offset, page };
  }, [api, url]);

  const load = useCallback(async (offset: number) => {
    setLoading(true);
    try {
      const pending = ahead.current?.offset === offset ? ahead.current.page : api<Page>(url(offset));
      const p = await pending;
      setItems((prev) => (offset === 0 ? p.photos : [...prev, ...p.photos.filter((x) => !prev.some((y) => y.itemId === x.itemId))]));
      setNextOffset(p.nextOffset);
      setError(null);
      prefetch(p.nextOffset);
    } catch (e) {
      ahead.current = null;
      setError(`Couldn't load the photos (${message(e)}).`);
    } finally {
      setLoading(false);
    }
  }, [api, url, prefetch]);
  useEffect(() => {
    ahead.current = null; setTicked(new Set()); setSelecting(false);
    if (!waitingOpen) load(0);
  }, [load, waitingOpen]);

  const visible = useMemo(() => items.filter((p) => !undo.hidden.has(p.itemId)), [items, undo.hidden]);
  const drop = useCallback((ids: string[]) => setItems((prev) => prev.filter((p) => !ids.includes(p.itemId))), []);
  const more = useCallback(() => { if (nextOffset !== null && !loading) load(nextOffset); }, [nextOffset, loading, load]);

  // Keep = saved at once, Undo takes it back on the server.
  const keep = useCallback((photos: SellerPhoto[]) => {
    const ids = photos.map((p) => p.itemId);
    if (!ids.length) return;
    setError(null);
    let kept: string[] = [];
    undo.start({
      ids,
      count: ids.length,
      run: async () => {
        try {
          const r = await api<{ confirmed: string[]; failed: Array<{ itemId: string; error: string }> }>(
            `${base}/confirm-many`, { method: 'POST', body: { itemIds: ids } });
          kept = r.confirmed;
          drop(kept);
          if (r.failed.length) {
            setError(`Couldn't keep ${r.failed.length} (${r.failed[0].error}). ${r.failed.length === 1 ? "It's" : "They're"} back in To check.`);
          }
        } catch (e) {
          setError(`Couldn't keep ${ids.length === 1 ? 'it' : 'them'} (${message(e)}). ${ids.length === 1 ? "It's" : "They're"} back in To check.`);
        }
        onChanged();
      },
      revert: async () => {
        const failed: string[] = [];
        for (const id of kept) {
          try { await api(`${base}/${encodeURIComponent(id)}/undo`, { method: 'POST', body: {} }); } catch { failed.push(id); }
        }
        await load(0);
        onChanged();
        return failed.length ? `${failed.length} couldn't be put back in To check; ${failed.length === 1 ? 'it stays' : 'they stay'} kept.` : null;
      },
    });
  }, [api, drop, load, onChanged, undo]);

  // Remove = held until the Undo bar goes; Undo never sends it.
  const remove = useCallback((photo: SellerPhoto, reason: string) => {
    setError(null);
    undo.start({
      ids: [photo.itemId],
      count: 1,
      run: async (send) => {
        try {
          await api(`${base}/${encodeURIComponent(photo.itemId)}/remove`, { method: 'POST', body: { reason }, ...send });
          drop([photo.itemId]);
        } catch (e) {
          setError(`Couldn't remove ${titleOf(photo)} (${message(e)}). It's back in To check and still on its pin.`);
        }
        onChanged();
      },
    });
  }, [api, drop, onChanged, undo]);

  // A kept photo can go back to To check (it was never taken down).
  const backToCheck = useCallback(async (photo: SellerPhoto) => {
    try {
      await api(`${base}/${encodeURIComponent(photo.itemId)}/undo`, { method: 'POST', body: {} });
      drop([photo.itemId]);
      onChanged();
    } catch (e) {
      setError(`Couldn't move it back (${message(e)}).`);
    }
  }, [api, drop, onChanged]);

  const { tile } = gridLayout(width);
  const toggle = (id: string) => setTicked((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });
  const tickedPhotos = visible.filter((p) => ticked.has(p.itemId));

  // Keys in the grid (web): U undoes the last decision.
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || viewing !== null) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e)) return;
      if (e.key.toLowerCase() === 'u') { e.preventDefault(); undo.undo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, viewing]);

  return (
    <View style={{ gap: 12 }}>
      <View style={styles.gridHead}>
        <Pressable onPress={onBack} accessibilityRole="button" accessibilityLabel="All sellers" style={styles.back} testID="seller-back">
          <Feather name="chevron-left" size={18} color={colors.homeCoralDeep} />
          <Text style={[liveStyles.note, { color: colors.homeCoralDeep, fontFamily: 'Inter_600SemiBold' }]}>All sellers</Text>
        </Pressable>
      </View>
      <Text style={[styles.sellerName, { color: colors.homeInk }]} accessibilityRole="header">{sellerName(row.seller)}</Text>
      <View style={liveStyles.wrap}>
        {STATES.map(([s, label, key]) => (
          <FilterChip key={s} label={`${label} · ${row[key].toLocaleString()}`} on={grid === s}
            onPress={() => setState(s)} testID={`seller-state-${s}`} />
        ))}
        {renderWaiting && (
          <FilterChip label={`Waiting · ${(row.waiting ?? 0).toLocaleString()}`} on={waitingOpen}
            onPress={() => setState('waiting')} testID="seller-state-waiting" />
        )}
      </View>
      {waitingOpen && renderWaiting ? renderWaiting(row.seller, onChanged) : <>
      {state === 'to_review' && visible.length > 0 && (
        <View style={liveStyles.wrap}>
          {selecting ? (
            <>
              <Btn kind="primary" icon="check" label={tickedPhotos.length ? `Keep ${tickedPhotos.length}` : 'Tick photos to keep'}
                disabled={!tickedPhotos.length} testID="keep-many"
                onPress={() => { keep(tickedPhotos); setTicked(new Set()); setSelecting(false); }} />
              <Btn label="Tick all shown" onPress={() => setTicked(new Set(visible.map((p) => p.itemId)))} />
              <Btn label="Cancel" onPress={() => { setTicked(new Set()); setSelecting(false); }} />
            </>
          ) : (
            <>
              <Btn icon="check-square" label="Select" onPress={() => setSelecting(true)} testID="select-mode" />
              <Text style={[liveStyles.meta, { color: colors.homeMuted, flex: 1 }]}>Tap a photo to see it large and compare.</Text>
            </>
          )}
        </View>
      )}
      <BulkUndoBar undo={undo} label={undoLabelFor(undo)} />
      {error && <Text style={[liveStyles.note, { color: colors.destructive }]}>{error}</Text>}

      <View style={styles.grid} onLayout={(e) => setWidth(e.nativeEvent.layout.width)} testID="seller-grid">
        {width > 0 && visible.map((p, i) => {
          const on = ticked.has(p.itemId);
          return (
            <Pressable key={p.itemId} testID={`seller-tile-${p.itemId}`}
              onPress={() => (selecting ? toggle(p.itemId) : setViewing(i))}
              accessibilityRole={selecting ? 'checkbox' : 'button'}
              accessibilityState={selecting ? { checked: on } : undefined}
              accessibilityLabel={selecting ? titleOf(p) : `Open photo: ${titleOf(p)}`}
              style={{ width: tile, gap: 4 }}>
              <View style={[styles.tileImg, { width: tile, height: tile, backgroundColor: colors.homeAqua, borderColor: on ? colors.homeCoral : colors.homeLine, borderWidth: on ? 3 : 1 }]}>
                {p.photoUrl ? <Image source={{ uri: p.photoUrl }} style={styles.fillImg} resizeMode="contain" /> : <Feather name="image" size={24} color={colors.homeMuted} />}
                {selecting && (
                  <View style={[styles.tick, { backgroundColor: on ? colors.homeCoral : colors.homeSurface, borderColor: colors.homeCoral }]}>
                    {on && <Feather name="check" size={16} color={colors.homeSurface} />}
                  </View>
                )}
              </View>
              <Text style={[styles.tileTitle, { color: colors.homeInk }]} numberOfLines={2}>{titleOf(p)}</Text>
            </Pressable>
          );
        })}
      </View>

      {loading ? <ActivityIndicator style={{ marginTop: 8 }} color={colors.homeCoral} />
        : visible.length === 0 ? (
          <Text style={[liveStyles.note, { color: colors.homeMuted }]}>
            {state === 'to_review' ? `Nothing left to check for ${sellerName(row.seller)}.` : `No ${state === 'confirmed' ? 'kept' : 'removed'} photos.`}
          </Text>
        ) : nextOffset !== null ? (
          <View style={{ alignSelf: 'center' }}><Btn label="Show more" onPress={more} testID="seller-more" /></View>
        ) : null}

      {viewing !== null && visible[Math.min(viewing, visible.length - 1)] && (
        <PhotoViewer
          photos={visible} index={Math.min(viewing, visible.length - 1)} state={state} undo={undo}
          onIndex={(i) => { setViewing(i); if (i >= visible.length - 3) more(); }}
          onClose={() => setViewing(null)}
          onKeep={(p) => keep([p])}
          onRemove={remove}
          onBackToCheck={backToCheck} />
      )}
      </>}
    </View>
  );
}

const isTyping = (e: KeyboardEvent) => {
  const t = e.target as { tagName?: string; isContentEditable?: boolean } | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || !!t.isContentEditable);
};

// ── Large view ───────────────────────────────────────────────────────────────

function PhotoViewer({ photos, index, state, undo, onIndex, onClose, onKeep, onRemove, onBackToCheck }: {
  photos: SellerPhoto[]; index: number; state: ReviewState; undo: UndoState;
  onIndex: (i: number) => void; onClose: () => void;
  onKeep: (p: SellerPhoto) => void; onRemove: (p: SellerPhoto, reason: string) => void; onBackToCheck: (p: SellerPhoto) => void;
}) {
  const colors = useColors();
  const router = useRouter();
  const win = useWindowDimensions();
  const p = photos[index];
  const [reasons, setReasons] = useState(false);
  useEffect(() => { setReasons(false); }, [p.itemId]);
  const canDecide = state === 'to_review';
  const next = useCallback(() => { if (index < photos.length - 1) onIndex(index + 1); }, [index, photos.length, onIndex]);
  const previous = useCallback(() => { if (index > 0) onIndex(index - 1); }, [index, onIndex]);
  // After a decision the photo leaves the list, so the same index is the next photo.
  const keep = useCallback(() => { if (canDecide) onKeep(p); }, [canDecide, onKeep, p]);
  const pick = useCallback((r: string) => { if (canDecide) { setReasons(false); onRemove(p, r); } }, [canDecide, onRemove, p]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e)) return;
      const a = viewerKey(e.key, reasons, PHOTO_REMOVE_REASONS.length);
      if (!a) return;
      e.preventDefault();
      if (a.do === 'keep') keep();
      else if (a.do === 'remove') { if (canDecide) setReasons(true); }
      else if (a.do === 'reason') pick(PHOTO_REMOVE_REASONS[a.index]);
      else if (a.do === 'undo') undo.undo();
      else if (a.do === 'next') next();
      else if (a.do === 'previous') previous();
      else onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [reasons, canDecide, keep, pick, undo, next, previous, onClose]);

  const swipe = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 20 && Math.abs(g.dx) > Math.abs(g.dy),
    onPanResponderRelease: (_e, g) => { if (g.dx < -50) next(); else if (g.dx > 50) previous(); },
  }), [next, previous]);

  // Side by side; each photo as large as the screen allows.
  const pad = 16;
  const pictures = p.earlierImageUrl ? 2 : 1;
  const side = Math.floor(Math.min(520, (Math.min(win.width, 1100) - pad * 2 - (pictures - 1) * TILE_GAP) / pictures));
  const meta = [p.pinSet, p.pinYear ? String(p.pinYear) : null].filter(Boolean).join(' · ');

  return (
    <Modal visible transparent={false} animationType="fade" onRequestClose={onClose}>
      <View style={[styles.viewer, { backgroundColor: colors.homeBackground }]} testID="photo-viewer">
        <View style={styles.viewerBar}>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" style={styles.iconBtn} testID="viewer-close">
            <Feather name="x" size={22} color={colors.homeInk} />
          </Pressable>
          <Text style={[liveStyles.meta, { color: colors.homeMuted, flex: 1, textAlign: 'center' }]}>
            {sellerName(p.seller)} · {index + 1} of {photos.length}
          </Text>
          <Pressable onPress={previous} disabled={index === 0} accessibilityRole="button" accessibilityLabel="Previous photo"
            accessibilityState={{ disabled: index === 0 }} style={[styles.iconBtn, { opacity: index === 0 ? 0.4 : 1 }]} testID="viewer-previous">
            <Feather name="chevron-left" size={22} color={colors.homeInk} />
          </Pressable>
          <Pressable onPress={next} disabled={index >= photos.length - 1} accessibilityRole="button" accessibilityLabel="Next photo"
            accessibilityState={{ disabled: index >= photos.length - 1 }} style={[styles.iconBtn, { opacity: index >= photos.length - 1 ? 0.4 : 1 }]} testID="viewer-next">
            <Feather name="chevron-right" size={22} color={colors.homeInk} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={[styles.viewerBody, { padding: pad }]}>
          <View style={styles.pair} {...swipe.panHandlers}>
            <Picture uri={p.photoUrl} side={side} caption="Seller's photo" label={`Seller's photo of ${titleOf(p)}`} dark />
            {p.earlierImageUrl && <Picture uri={p.earlierImageUrl} side={side} caption="Earlier photo" label={`The pin's earlier photo of ${titleOf(p)}`} />}
          </View>
          {!p.earlierImageUrl && (
            <Text style={[liveStyles.meta, { color: colors.homeMuted, textAlign: 'center' }]}>The pin had no photo before this one.</Text>
          )}

          <View style={{ gap: 4, width: '100%', maxWidth: 720 }}>
            {p.pinhuntId ? (
              <Pressable onPress={() => { onClose(); router.push(`/pin/${p.pinhuntId}` as Href); }} accessibilityRole="link"
                accessibilityLabel={`Open pin: ${titleOf(p)}`} hitSlop={linkHitSlop(24)}>
                <Text style={[styles.viewerTitle, { color: colors.homeInk, textDecorationLine: 'underline' }]}>{titleOf(p)}</Text>
              </Pressable>
            ) : <Text style={[styles.viewerTitle, { color: colors.homeInk }]}>{titleOf(p)}</Text>}
            {meta ? <Text style={[liveStyles.note, { color: colors.homeMuted }]}>{meta}</Text> : null}
            {p.pinhuntId ? <Text style={[liveStyles.meta, { color: colors.homeMuted }]}>{p.pinhuntId}</Text> : null}
            {p.listingUrl && isSafeListingUrl(p.listingUrl) ? (
              <Pressable onPress={() => openListingUrl(p.listingUrl!)} accessibilityRole="link"
                accessibilityLabel={`eBay listing: ${p.listingTitle ?? 'open'}`} hitSlop={linkHitSlop(18)} style={styles.listing}>
                <Feather name="external-link" size={13} color={colors.homeCoralDeep} />
                <Text style={[liveStyles.note, { color: colors.homeCoralDeep, flex: 1 }]} numberOfLines={2}>{p.listingTitle ?? 'eBay listing'}</Text>
              </Pressable>
            ) : p.listingTitle ? <Text style={[liveStyles.note, { color: colors.homeMuted }]}>{p.listingTitle}</Text> : null}

            {canDecide ? (
              <View style={{ gap: 10, marginTop: 8 }}>
                {reasons ? (
                  <>
                    <Text style={[liveStyles.note, { color: colors.homeInk }]}>
                      Why is it coming down? {p.hasEarlierPhoto ? 'The pin goes back to its earlier photo.' : 'The pin will have no photo until someone adds one.'}
                    </Text>
                    <View style={liveStyles.wrap}>
                      {PHOTO_REMOVE_REASONS.map((r, i) => (
                        <Btn key={r} kind="danger" label={Platform.OS === 'web' ? `${i + 1}  ${r}` : r} accessibilityLabel={`Remove: ${r}`} onPress={() => pick(r)} testID={`reason-${i + 1}`} />
                      ))}
                      <Btn label="Cancel" onPress={() => setReasons(false)} />
                    </View>
                  </>
                ) : (
                  <View style={styles.decide}>
                    <BigButton label="Keep" icon="check" kind="keep" onPress={keep} hint="K" testID="viewer-keep" />
                    <BigButton label="Remove" icon="eye-off" kind="remove" onPress={() => setReasons(true)} hint="R" testID="viewer-remove" />
                  </View>
                )}
              </View>
            ) : state === 'confirmed' ? (
              <View style={{ gap: 8, marginTop: 8 }}>
                <Text style={[liveStyles.note, { color: colors.homeMuted }]}>Kept. It stays on its pin.</Text>
                <View style={liveStyles.wrap}><Btn icon="rotate-ccw" label="Back to To check" onPress={() => onBackToCheck(p)} /></View>
              </View>
            ) : (
              <Text style={[liveStyles.note, { color: colors.homeMuted, marginTop: 8 }]}>
                Removed{p.note ? `: ${p.note}` : ''}. To put it back, reopen it in its batch and publish it again.
              </Text>
            )}
            {Platform.OS === 'web' && canDecide && (
              <Text style={[liveStyles.meta, { color: colors.homeMuted, marginTop: 4 }]}>Keys: K keep · R remove, then 1–4 · U undo · ← → previous / next</Text>
            )}
          </View>
        </ScrollView>
        <View style={styles.viewerUndo}><BulkUndoBar undo={undo} label={undoLabelFor(undo)} /></View>
      </View>
    </Modal>
  );
}

/** The viewer has no label state of its own: a held answer is a removal, a sent one a keep. */
function undoLabelFor(undo: UndoState) {
  return undo.pending && !undo.pending.revert ? 'removed' : 'kept';
}

function Picture({ uri, side, caption, label, dark }: { uri: string | null; side: number; caption: string; label: string; dark?: boolean }) {
  const colors = useColors();
  return (
    <View style={{ width: side, gap: 4 }}>
      <View style={[styles.picture, { width: side, height: side, backgroundColor: dark ? colors.homeInk : colors.homeSurface, borderColor: colors.homeLine }]}>
        {uri ? <Image source={{ uri }} style={styles.fillImg} resizeMode="contain" accessibilityLabel={label} />
          : <Feather name="image" size={28} color={colors.homeMuted} accessibilityLabel={`${label}: not available`} />}
      </View>
      <Text style={[liveStyles.meta, { color: colors.homeMuted }]}>{caption}</Text>
    </View>
  );
}

function BigButton({ label, icon, kind, onPress, hint, testID }: {
  label: string; icon: React.ComponentProps<typeof Feather>['name']; kind: 'keep' | 'remove'; onPress: () => void; hint: string; testID?: string;
}) {
  const colors = useColors();
  const keep = kind === 'keep';
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} testID={testID}
      style={[styles.big, { backgroundColor: keep ? colors.owned : 'transparent', borderColor: keep ? colors.owned : colors.destructive }]}>
      <Feather name={icon} size={20} color={keep ? colors.homeSurface : colors.destructive} />
      <Text style={[styles.bigText, { color: keep ? colors.homeSurface : colors.destructive }]}>{label}</Text>
      {Platform.OS === 'web' && <Text style={[liveStyles.meta, { color: keep ? colors.homeSurface : colors.destructive, opacity: 0.8 }]}>{hint}</Text>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  sellerRow: { borderWidth: 1, borderRadius: radius.md, padding: 12, gap: 6, minHeight: MIN_TOUCH },
  sellerHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  sellerName: { flex: 1, fontSize: 16, fontFamily: 'Inter_700Bold' },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  fill: { height: 6 },
  samples: { flexDirection: 'row', gap: 6, marginTop: 4 },
  sample: { width: 44, height: 44, borderRadius: radius.sm },
  gridHead: { flexDirection: 'row', alignItems: 'center' },
  back: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: MIN_TOUCH, paddingRight: 8 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: TILE_GAP },
  tileImg: { borderRadius: radius.md, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  fillImg: { width: '100%', height: '100%' },
  tick: { position: 'absolute', top: 8, right: 8, width: 28, height: 28, borderRadius: 14, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  tileTitle: { fontSize: 13, fontFamily: 'Inter_600SemiBold', lineHeight: 17 },
  viewer: { flex: 1 },
  viewerBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingTop: Platform.OS === 'ios' ? 48 : 8, gap: 4 },
  iconBtn: { minWidth: MIN_TOUCH, minHeight: MIN_TOUCH, alignItems: 'center', justifyContent: 'center' },
  viewerBody: { alignItems: 'center', gap: 12, paddingBottom: 96 },
  pair: { flexDirection: 'row', gap: TILE_GAP, justifyContent: 'center' },
  picture: { borderWidth: 1, borderRadius: radius.md, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  viewerTitle: { fontSize: 18, fontFamily: 'Inter_700Bold', lineHeight: 24 },
  listing: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  decide: { flexDirection: 'row', gap: 12 },
  big: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 56, borderRadius: radius.md, borderWidth: 2 },
  bigText: { fontSize: 16, fontFamily: 'Inter_700Bold' },
  viewerUndo: { position: 'absolute', left: 16, right: 16, bottom: Platform.OS === 'ios' ? 34 : 16 },
});
