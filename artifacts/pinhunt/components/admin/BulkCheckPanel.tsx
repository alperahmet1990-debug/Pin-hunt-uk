/**
 * Check (#1055): the bulk batch screen's default view. One full-width card
 * per matched photo (components/admin/BulkCheckCard.tsx); confident matches
 * start ticked. "Yes to N ticked, then show more" (sticky at the bottom)
 * confirms the ticked ones; unticked ones stay for later. Every Yes is sent
 * at once and shows "N confirmed · Undo" for a few seconds; Undo takes it back
 * on the server (bulkMatcher.ts useUndoableAction, POST …/unconfirm, #1067).
 *
 * Confirmed cards leave at once and come back with a message if saving
 * fails. The next page's details and pictures load in the background.
 *
 * Keyboard (web, iPad with a keyboard in the browser): Y yes to ticked,
 * Space tick the focused card, 1/2 use its first/second suggestion,
 * F find pin, ↑/↓ (or K/J) move between cards.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useColors } from '@/hooks/useColors';
import { spacing } from '@/constants/theme';
import { Button } from '@/components/ui/Button';
import { CropModal } from '@/components/admin/BulkCropModal';
import { BulkCheckCard, nextSuggestions } from '@/components/admin/BulkCheckCard';
import { BulkFindPinSheet, type FindPinTarget } from '@/components/admin/BulkFindPinSheet';
import { BulkUndoBar } from '@/components/admin/BulkUndoBar';
import { BulkZoomOverlay, type ZoomPair } from '@/components/admin/BulkZoomOverlay';
import { AutoConfirmBanner } from '@/components/admin/BulkAutoConfirmBanner';
import {
  CHECK_STATUSES, eachLimited, prefetchImages, unconfirmPhotos, useApi,
  type Candidate, type ItemDetail, type ListingInfo, type ListItem, type UndoState,
} from '@/components/admin/bulkMatcher';

/** Cards shown at once; more appear as these are answered (or with Show more). */
export const CHECK_PAGE = 10;

/** Starts ticked: a confident match checked against a reference picture, of one pin. */
export function startsTicked(item: Pick<ListItem, 'status' | 'match_band' | 'match_verified'>, detail: ItemDetail): boolean {
  return item.status === 'suggested' && item.match_band === 'confident' && item.match_verified !== false
    && detail.item.match_verified !== false && !detail.multiPin && detail.item.candidates.length > 0;
}

export function BulkCheckPanel({
  batchId, items, patchItem, reload, undo, header, footer, emptyExtra, bulkPaused, onCreatePin,
}: {
  batchId: string;
  items: ListItem[];
  patchItem: (id: string, p: Partial<ListItem>) => void;
  reload: () => void;
  undo: UndoState;
  /** Above the cards (batch header, notices), inside the same scroll. */
  header: React.ReactNode;
  /** Below the cards (batch tools). */
  footer?: React.ReactNode;
  /** Shown when nothing is left to check (e.g. the photos being matched). */
  emptyExtra?: React.ReactNode;
  bulkPaused: boolean;
  onCreatePin: (itemId: string, listing: ListingInfo | null | undefined) => void;
}) {
  const colors = useColors();
  const api = useApi();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const twoColumns = width >= 900;

  const [details, setDetails] = useState<Record<string, ItemDetail>>({});
  const [override, setOverride] = useState<Record<string, { c: Candidate; manual: boolean }>>({});
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set());
  const [shown, setShown] = useState(CHECK_PAGE);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const [find, setFind] = useState<FindPinTarget | null>(null);
  const [cropping, setCropping] = useState<ListItem | null>(null);
  const [zoom, setZoom] = useState<ZoomPair | null>(null);
  const seen = useRef(new Set<string>());
  const inflight = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);

  const queue = useMemo(
    () => items.filter((i) => CHECK_STATUSES.includes(i.status) && !undo.hidden.has(i.id)),
    [items, undo.hidden],
  );
  const page = useMemo(() => queue.slice(0, shown), [queue, shown]);

  // Details for the cards on screen and the next page; the next page's pictures warmed up.
  useEffect(() => {
    for (const it of queue.slice(0, shown + CHECK_PAGE)) {
      if (details[it.id] || inflight.current.has(it.id)) continue;
      inflight.current.add(it.id);
      api<ItemDetail>(`/admin/bulk-images/items/${encodeURIComponent(it.id)}`).then((d) => {
        if (!mounted.current) return;
        setDetails((m) => ({ ...m, [it.id]: d }));
        if (!seen.current.has(it.id)) {
          seen.current.add(it.id);
          if (startsTicked(it, d)) setTicked((s) => new Set(s).add(it.id));
        }
      }).catch(() => {}).finally(() => { inflight.current.delete(it.id); });
    }
    prefetchImages(queue.slice(shown, shown + CHECK_PAGE).flatMap((i) => [i.originalUrl, i.topCandidate?.imageUrl]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue, shown]);

  const chosen = useCallback((id: string): Candidate | undefined => override[id]?.c ?? details[id]?.item.candidates[0], [override, details]);
  const tickedOnPage = page.filter((i) => ticked.has(i.id) && chosen(i.id));
  const focused = page.find((i) => i.id === focusedId) ?? page[0] ?? null;

  const setTick = useCallback((id: string, on: boolean) => setTicked((s) => {
    const n = new Set(s);
    if (on) n.add(id); else n.delete(id);
    return n;
  }), []);
  const use = useCallback((id: string, c: Candidate, manual = false) => {
    setOverride((m) => ({ ...m, [id]: { c, manual } }));
    setTick(id, true);
  }, [setTick]);

  /** Yes to the ticked cards: they leave and are sent now; Undo takes them back (#1067). */
  const yesTicked = useCallback(() => {
    const picks = tickedOnPage.map((i) => ({ id: i.id, c: chosen(i.id)!, manual: !!override[i.id]?.manual }));
    if (!picks.length) return;
    setErrors((e) => {
      const n = { ...e };
      picks.forEach((p) => delete n[p.id]);
      return n;
    });
    undo.start({
      ids: picks.map((p) => p.id),
      count: picks.length,
      run: async (send) => {
        await eachLimited(picks, 4, async ({ id, c, manual }) => {
          try {
            await api(`/admin/bulk-images/items/${encodeURIComponent(id)}/confirm`, {
              method: 'POST', ...send, body: { pinhuntId: c.pinhuntId, ...(manual ? { method: 'manual_search' } : {}) },
            });
            patchItem(id, { status: 'confirmed', matched_pinhunt_id: c.pinhuntId, matchedTitle: c.title });
          } catch (e) {
            setErrors((x) => ({ ...x, [id]: `Couldn't save the Yes (${e instanceof Error ? e.message : 'failed'}). It's back here.` }));
          }
        });
        reload();
      },
      revert: async () => {
        try { return await unconfirmPhotos(api, batchId, picks.map((p) => p.id), patchItem); } finally { reload(); }
      },
      // Back in Check, still ticked and on the same pick.
      undo: () => picks.forEach((p) => setTick(p.id, true)),
    });
  }, [tickedOnPage, chosen, override, undo, api, patchItem, reload, batchId, setTick]);

  /** Skip or flag from Find pin: sent at once (not a Yes). */
  const setState = useCallback(async (id: string, path: 'skip' | 'flag') => {
    setFind(null);
    try {
      await api(`/admin/bulk-images/items/${encodeURIComponent(id)}/${path}`, { method: 'POST', body: {} });
      patchItem(id, { status: path === 'skip' ? 'skipped' : 'flagged' });
      reload();
    } catch (e) {
      setErrors((x) => ({ ...x, [id]: e instanceof Error ? e.message : 'Something went wrong.' }));
    }
  }, [api, patchItem, reload]);

  const openFind = useCallback((it: ListItem) => setFind({ item: it, detail: details[it.id], current: chosen(it.id) }), [details, chosen]);

  // Keyboard on web (and an iPad keyboard in the browser).
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
      if (e.metaKey || e.ctrlKey || e.altKey || find || cropping) return;
      const k = e.key.toLowerCase();
      const move = (d: number) => {
        const idx = Math.max(0, page.findIndex((i) => i.id === focused?.id));
        const next = page[Math.min(page.length - 1, Math.max(0, idx + d))];
        if (next) setFocusedId(next.id);
      };
      if (k === 'y') { e.preventDefault(); yesTicked(); }
      else if (!focused) return;
      else if (k === ' ') { e.preventDefault(); if (chosen(focused.id)) setTick(focused.id, !ticked.has(focused.id)); }
      else if (k === '1' || k === '2') {
        const c = nextSuggestions(details[focused.id], chosen(focused.id))[Number(k) - 1];
        if (c) use(focused.id, c);
      } else if (k === 'f') { e.preventDefault(); openFind(focused); }
      else if (k === 'arrowdown' || k === 'j') { e.preventDefault(); move(1); }
      else if (k === 'arrowup' || k === 'k') { e.preventDefault(); move(-1); }
      else return;
      setKeyboard(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [find, cropping, page, focused, ticked, details, chosen, yesTicked, setTick, use, openFind]);

  const n = tickedOnPage.length;
  return (
    <View style={{ flex: 1 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.content}>
        {header}
        {!bulkPaused && !undo.pending ? (
          <AutoConfirmBanner batchId={batchId} suggested={queue.filter((i) => i.status === 'suggested').length} reload={reload} undo={undo} />
        ) : null}
        {page.length === 0 ? (
          <View style={{ gap: spacing.md }}>
            <Text style={[styles.meta, { color: colors.homeMuted }]}>Nothing to check right now.</Text>
            {emptyExtra}
          </View>
        ) : (
          <>
            <Text style={[styles.meta, { color: colors.homeMuted }]}>
              Tap a card to tick it. Press and hold a photo to zoom both side by side. Wrong pin? Tap the right one underneath.
              {Platform.OS === 'web' ? '  Keys: Y yes to ticked · Space tick · 1/2 use a suggestion · F find pin.' : ''}
            </Text>
            <View style={styles.helpRow}>
              <Pressable onPress={() => setTicked(new Set(page.filter((i) => chosen(i.id)).map((i) => i.id)))} accessibilityRole="button"
                accessibilityLabel={`Tick all ${page.length} on this page`} style={styles.linkHit} hitSlop={8}>
                <Text style={[styles.link, { color: colors.homeCoralDeep }]}>Tick all</Text>
              </Pressable>
              <Pressable onPress={() => setTicked(new Set())} accessibilityRole="button" accessibilityLabel="Untick all on this page"
                style={styles.linkHit} hitSlop={8}>
                <Text style={[styles.link, { color: colors.homeCoralDeep }]}>Untick all</Text>
              </Pressable>
            </View>
            <View style={styles.cards}>
              {page.map((it) => (
                <View key={it.id} style={{ width: twoColumns ? '49%' : '100%' }}>
                  <BulkCheckCard
                    item={it}
                    detail={details[it.id]}
                    choice={chosen(it.id)}
                    ticked={ticked.has(it.id)}
                    focused={keyboard && focused?.id === it.id}
                    error={errors[it.id]}
                    onFocus={() => setFocusedId(it.id)}
                    onToggle={() => setTick(it.id, !ticked.has(it.id))}
                    onUse={(c) => use(it.id, c)}
                    onFind={() => openFind(it)}
                    onZoom={setZoom}
                  />
                </View>
              ))}
            </View>
            {queue.length > page.length ? (
              <Button label={`Show ${Math.min(CHECK_PAGE, queue.length - page.length)} more (${queue.length - page.length} left)`}
                variant="secondary" size="compact" onPress={() => setShown((s) => s + CHECK_PAGE)} />
            ) : null}
          </>
        )}
        {footer}
      </ScrollView>

      <View style={[styles.bottom, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine, paddingBottom: Math.max(insets.bottom, spacing.md) }]}>
        <View style={styles.undoSlot} pointerEvents="box-none">
          <BulkUndoBar undo={undo} />
        </View>
        <View style={styles.bottomInner}>
          <Button label={n === 0 ? 'Tick a card to say Yes' : `Yes to ${n} ticked, then show more`} icon="check-circle" onPress={yesTicked} disabled={n === 0} />
          <Text style={[styles.meta, { color: colors.homeMuted, textAlign: 'center' }]}>Unticked ones stay in Check for later.</Text>
        </View>
      </View>

      <BulkZoomOverlay pair={zoom} onClose={() => setZoom(null)} />
      <BulkFindPinSheet
        target={find}
        onClose={() => setFind(null)}
        onPick={(c) => { if (find) use(find.item.id, c, true); setFind(null); }}
        onCreate={() => { if (find) { const f = find; setFind(null); onCreatePin(f.item.id, f.detail?.listing); } }}
        // The crop editor is its own modal: close this sheet first (expo-native-picker-presentation).
        onCrop={() => { if (find) { const f = find; setFind(null); setTimeout(() => setCropping(f.item), Platform.OS === 'ios' ? 350 : 0); } }}
        onSkip={() => find && setState(find.item.id, 'skip')}
        onFlag={() => find && setState(find.item.id, 'flag')}
      />
      {cropping ? (
        <CropModal keepLabel="Use the same match"
          item={{ id: cropping.id, originalUrl: cropping.originalUrl, pixian_calls: cropping.pixian_calls }}
          onClose={() => setCropping(null)}
          onDone={(r) => {
            const id = cropping.id;
            setCropping(null);
            // A new crop: load the card again (new photo, maybe a new match).
            setDetails((m) => { const { [id]: _, ...rest } = m; return rest; });
            if (r?.status === 'uploaded') patchItem(id, { status: 'uploaded' });
            reload();
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: spacing.lg, gap: 14, paddingBottom: spacing.xxl, maxWidth: 1100, width: '100%', alignSelf: 'center' },
  meta: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  link: { fontSize: 12, fontFamily: 'Inter_600SemiBold', paddingVertical: 4 },
  helpRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.lg, marginTop: -spacing.sm },
  linkHit: { minHeight: 44, justifyContent: 'center' },
  cards: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between' },
  bottom: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.md, paddingHorizontal: spacing.lg },
  bottomInner: { gap: 6, maxWidth: 560, width: '100%', alignSelf: 'center' },
  undoSlot: { position: 'absolute', left: spacing.lg, right: spacing.lg, bottom: '100%', marginBottom: spacing.sm },
});
