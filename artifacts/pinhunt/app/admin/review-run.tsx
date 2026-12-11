/**
 * Admin Review hub, one card at a time (#927). Runs through every lane with
 * something waiting, most urgent first, starting at `?lane=` if given.
 *
 * Card: their photo left, our matched pin right, name, confidence and source
 * below; three thumb-reach buttons: Reject · Different pin (or Open) · Approve.
 *
 * Undo: a decision is held for 5 seconds before it's sent, and the next card
 * shows straight away. Undo inside that window puts the card back and sends
 * nothing. Leaving the screen sends a held decision at once. If sending
 * fails, the card goes back to the front of its lane with the reason.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { useAuth } from '@/context/AuthContext';
import { useMarketplace } from '@/hooks/useMarketplace';
import { radius, spacing } from '@/constants/theme';
import {
  approveFor, BATCH_LANES, cardFacts, failureNote, fetchLane, fetchSummary, isCollectorBoardPhoto, isRematching, REMATCHING_NOTE, LANE_SPECS, PICK_SEARCH_DELAY_MS, rejectFor, ReviewActionError, searchCatalogue, specFor, UNDO_MS,
  type ActionContext, type LaneKey, type LaneSummary, type PinPick, type ReviewItem, type Suggestion,
} from '@/lib/adminReview';

interface LaneState { index: number; items: ReviewItem[]; total: number; position: number }

interface Held {
  label: string;
  item: ReviewItem;
  run: () => Promise<void>;
  /** Where to go back to on Undo. */
  snapshot: LaneState;
}

function haptic(kind: 'light' | 'success') {
  if (Platform.OS === 'web') return;
  if (kind === 'success') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  else void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
}

export default function ReviewRunScreen() {
  const colors = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { lane: startLane } = useLocalSearchParams<{ lane?: string }>();
  const { session } = useAuth();
  const { repo } = useMarketplace();
  const token = session?.access_token ?? null;

  const [lanes, setLanes] = useState<LaneSummary[] | null>(null);
  const [state, setState] = useState<LaneState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [held, setHeld] = useState<Held | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [picking, setPicking] = useState(false);

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heldRef = useRef<Held | null>(null);
  /** Decided in this visit: never shown again even if the server still lists it. */
  const done = useRef(new Set<string>());
  const ctxRef = useRef<{ token: string | null; repo: typeof repo }>({ token, repo });
  ctxRef.current = { token, repo };

  const loadLane = useCallback(async (list: LaneSummary[], index: number): Promise<void> => {
    if (!token) return;
    if (index >= list.length) { setState({ index, items: [], total: 0, position: 0 }); return; }
    setLoading(true);
    try {
      const page = await fetchLane(token, list[index].key);
      const items = page.items.filter((i) => !done.current.has(`${i.lane}:${i.id}`));
      if (!items.length) { await loadLane(list, index + 1); return; }
      setState({ index, items, total: Math.max(page.total, items.length), position: 0 });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load this lane.');
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    if (!token) { setLoading(false); return; }
    let cancelled = false;
    (async () => {
      try {
        const summary = await fetchSummary(token);
        if (cancelled) return;
        const waiting = summary.lanes.filter((l) => (l.count ?? 0) > 0 && LANE_SPECS[l.key]);
        setLanes(waiting);
        const first = Math.max(0, waiting.findIndex((l) => l.key === startLane));
        await loadLane(waiting, first);
      } catch (e) {
        if (!cancelled) { setError(e instanceof Error ? e.message : 'Could not load the review queue.'); setLoading(false); }
      }
    })();
    return () => { cancelled = true; };
  }, [token, startLane, loadLane]);

  /** Send a held decision now. A failure puts the card back in front. */
  const send = useCallback(async (h: Held) => {
    try {
      await h.run();
    } catch (e) {
      done.current.delete(`${h.item.lane}:${h.item.id}`);
      // Sent back to be matched since this list loaded (a Yes taught its batch
      // a set): not a failure. It drops out now and comes back once matched.
      if (isRematching(e)) {
        setNotice(REMATCHING_NOTE);
        return;
      }
      setNotice(failureNote(h.label, e, "It's back in the queue."));
      setState((s) => (s && s.index === h.snapshot.index
        ? { ...s, items: [h.item, ...s.items.filter((i) => i.id !== h.item.id)], position: Math.max(0, s.position - 1) }
        : s));
    }
  }, []);

  const flush = useCallback(() => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const h = heldRef.current;
    heldRef.current = null;
    setHeld(null);
    if (h) void send(h);
  }, [send]);

  // Leaving the screen sends what's held. A failure can't bring the card back
  // any more, so it is said out loud instead of dropped.
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    const h = heldRef.current;
    if (h) {
      void h.run().catch((e) => {
        if (isRematching(e)) return; // comes back to the queue once matched
        const timedOut = e instanceof ReviewActionError && e.code === 'timeout';
        Alert.alert(timedOut ? 'No answer' : 'Not sent', `"${h.item.title}": ${failureNote(h.label, e, "It's still in the review queue.")}`);
      });
    }
  }, []);

  const decide = useCallback((label: string, item: ReviewItem, run: (ctx: ActionContext) => Promise<void>, extra: Partial<ActionContext> = {}, success = false) => {
    if (!state || !lanes) return;
    flush();
    haptic(success ? 'success' : 'light');
    setNotice(null);
    setRejecting(false);
    setPicking(false);
    const h: Held = {
      label,
      item,
      snapshot: state,
      run: () => run({ token: ctxRef.current.token ?? '', repo: ctxRef.current.repo, ...extra }),
    };
    heldRef.current = h;
    setHeld(h);
    done.current.add(`${item.lane}:${item.id}`);
    timer.current = setTimeout(flush, UNDO_MS);
    const rest = state.items.slice(1);
    if (rest.length) {
      setState({ ...state, items: rest, position: state.position + 1 });
    } else {
      // This page is done: fetch the lane again (decided cards are skipped),
      // or move to the next lane.
      setState({ ...state, items: [], position: state.position + 1 });
      void loadLane(lanes, state.index);
    }
  }, [state, lanes, flush, loadLane]);

  const undo = useCallback(() => {
    const h = heldRef.current;
    if (!h) return;
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    heldRef.current = null;
    setHeld(null);
    done.current.delete(`${h.item.lane}:${h.item.id}`);
    setState(h.snapshot);
    haptic('light');
  }, []);

  const switchLane = (index: number) => {
    if (!lanes || state?.index === index) return;
    flush();
    void loadLane(lanes, index);
  };

  const item = state?.items[0] ?? null;
  const lane = lanes && state ? lanes[state.index] : null;
  const spec = item ? specFor(item) : null;
  const botPad = Platform.OS === 'web' ? 16 : insets.bottom + 12;

  const heading = item && spec && state
    ? `${spec.noun} ${state.position + 1} of ${Math.max(state.total, state.position + state.items.length)}`
    : 'Review';

  return (
    <>
      <Stack.Screen options={{ title: 'Review' }} />
      <View style={{ flex: 1, backgroundColor: colors.homeBackground }}>
        <View style={[styles.header, { paddingHorizontal: spacing.lg }]}>
          <Text style={[styles.heading, { color: colors.homeInk }]} accessibilityRole="header" numberOfLines={1}>{heading}</Text>
          {held ? (
            <TouchableOpacity testID="undo" onPress={undo} accessibilityRole="button" accessibilityLabel={`Undo ${held.label}`} hitSlop={12}>
              <Text style={[styles.undo, { color: colors.homeCoral }]}>Undo</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        {lanes && lanes.length > 1 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips} style={{ flexGrow: 0 }}>
            {lanes.map((l, i) => {
              const on = state?.index === i;
              return (
                <Pressable key={l.key} testID={`chip-${l.key}`} onPress={() => switchLane(i)} accessibilityRole="button" accessibilityState={{ selected: on }}
                  style={[styles.chip, { backgroundColor: on ? colors.homeCoralDeep : colors.homeAqua }]}>
                  <Text style={[styles.chipLabel, { color: on ? colors.homeSurface : colors.homeInk }]}>{l.label}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {notice ? (
          <View testID="review-notice" style={[styles.notice, { backgroundColor: colors.destructive + '12', borderColor: colors.destructive + '30' }]}>
            <Feather name="alert-circle" size={14} color={colors.destructive} />
            <Text style={[styles.noticeText, { color: colors.destructive }]}>{notice}</Text>
            <Pressable onPress={() => setNotice(null)} accessibilityLabel="Dismiss" hitSlop={10}>
              <Feather name="x" size={14} color={colors.destructive} />
            </Pressable>
          </View>
        ) : null}

        {error ? (
          <View style={[styles.notice, { backgroundColor: colors.destructive + '12', borderColor: colors.destructive + '30' }]}>
            <Feather name="alert-circle" size={14} color={colors.destructive} />
            <Text style={[styles.noticeText, { color: colors.destructive }]}>{error}</Text>
          </View>
        ) : loading && !item ? (
          <View style={styles.center}><ActivityIndicator color={colors.homeCoral} /></View>
        ) : !item || !spec ? (
          <View style={styles.center}>
            <Feather name="check-circle" size={28} color={colors.owned} />
            <Text style={[styles.doneText, { color: colors.homeInk }]}>All done. Nothing else is waiting.</Text>
            <TouchableOpacity onPress={() => { flush(); router.back(); }} style={[styles.doneBtn, { borderColor: colors.homeLine }]}>
              <Text style={[styles.btnLabel, { color: colors.homeInk }]}>Back to Review</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingTop: spacing.sm, gap: spacing.md }}>
              {/* Collectors' photos are never batched (the server has no confident list for them). */}
              {BATCH_LANES.includes(item.lane) && !isCollectorBoardPhoto(item) ? (
                <TouchableOpacity
                  testID="open-batch"
                  onPress={() => { flush(); router.push({ pathname: '/admin/review-batch', params: { lane: item.lane } } as never); }}
                  accessibilityRole="button"
                  style={[styles.batchLink, { borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}
                >
                  <Feather name="grid" size={15} color={colors.homeCoralDeep} />
                  <Text style={[styles.batchLabel, { color: colors.homeCoralDeep }]}>Approve confident matches as a batch</Text>
                  <Feather name="chevron-right" size={15} color={colors.homeMuted} />
                </TouchableOpacity>
              ) : null}
              <Card item={item} />
            </ScrollView>

            <View style={[styles.bar, { paddingBottom: botPad, borderTopColor: colors.homeLine, backgroundColor: colors.homeBackground }]}>
              {rejecting ? (
                <RejectReasons
                  reasons={rejectFor(item).reasons}
                  onPick={(reason) => decide('Reject', item, (c) => rejectFor(item).run!(item, c), reason ? { reason } : {})}
                  onCancel={() => setRejecting(false)}
                />
              ) : (
                <Buttons
                  item={item}
                  onReject={() => {
                    const r = rejectFor(item);
                    if (!r.run) { setNotice(r.hint ?? 'Not available here.'); return; }
                    if (r.reasons.length) setRejecting(true);
                    else decide(r.label, item, (c) => r.run!(item, c));
                  }}
                  onMiddle={() => {
                    if (spec.middle.kind === 'open') { flush(); router.push(spec.middle.href(item)); return; }
                    setPicking(true);
                  }}
                  onApprove={() => {
                    const a = approveFor(item);
                    if (!a.run) { setNotice(a.hint ?? 'Not available here.'); return; }
                    decide(a.label, item, (c) => a.run!(item, c), {}, true);
                  }}
                />
              )}
            </View>
          </>
        )}

        {held ? (
          <View pointerEvents="box-none" style={[styles.toastWrap, { bottom: botPad + 90 }]}>
            <View style={[styles.toast, { backgroundColor: colors.homeInk }]}>
              <Text style={[styles.toastText, { color: colors.homeSurface }]} numberOfLines={1}>{held.label}: {held.item.title}</Text>
              <Pressable onPress={undo} accessibilityRole="button" hitSlop={10}>
                <Text style={[styles.toastUndo, { color: colors.homeSurface }]}>Undo</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </View>

      {item && spec?.middle.kind === 'different_pin' ? (
        <DifferentPin
          visible={picking}
          token={token}
          item={item}
          onClose={() => setPicking(false)}
          onUse={(pin) => {
            const middle = spec.middle;
            if (middle.kind !== 'different_pin') return;
            decide(`Moved to ${pin.title ?? pin.pinhuntId}`, item, (c) => middle.run(item, c), { pinhuntId: pin.pinhuntId }, true);
          }}
        />
      ) : null}
    </>
  );
}

// ─── Card ─────────────────────────────────────────────────────────────────────

function Tile({ uri, label, testID }: { uri: string | null; label: string; testID: string }) {
  const colors = useColors();
  return (
    <View testID={testID} style={[styles.tile, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
      <View style={[styles.tileImg, { backgroundColor: colors.homeAqua }]}>
        {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="contain" accessibilityLabel={label} />
          : <Feather name="image" size={24} color={colors.homeMuted} />}
      </View>
      <Text style={[styles.tileLabel, { color: colors.homeMuted }]} numberOfLines={1}>{label}</Text>
    </View>
  );
}

function Card({ item }: { item: ReviewItem }) {
  const colors = useColors();
  const others = (item.context.suggestions ?? []).filter((s) => s.pinhuntId !== item.pin?.pinhuntId).slice(0, 2);
  const text = typeof item.context.text === 'string' ? item.context.text : null;
  const showPair = item.pin || item.lane === 'seller_matches' || item.lane === 'board_photos';
  return (
    <View testID="review-card" style={{ gap: spacing.md }}>
      {showPair ? (
        <View style={styles.pair}>
          <Tile testID="their-photo" uri={item.theirImageUrl} label={item.lane === 'catalogue_validation' ? 'eBay listing' : 'Their photo'} />
          <Tile testID="our-pin" uri={item.pin?.imageUrl ?? null} label={item.pin ? item.pin.pinhuntId : 'No match'} />
        </View>
      ) : item.theirImageUrl ? (
        <Tile testID="their-photo" uri={item.theirImageUrl} label="Their photo" />
      ) : null}

      <Text style={[styles.cardTitle, { color: colors.homeInk }]}>{item.title}</Text>
      <Text style={[styles.facts, { color: colors.homeMuted }]}>{cardFacts(item)}</Text>

      {text ? (
        <View style={[styles.box, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
          <Text style={[styles.boxText, { color: colors.homeInk }]}>{text}</Text>
        </View>
      ) : null}

      {isCollectorBoardPhoto(item) ? <BoardContext uri={typeof item.context.boardImageUrl === 'string' ? item.context.boardImageUrl : null} /> : null}

      {item.lane === 'board_photos' && !isCollectorBoardPhoto(item) && item.context.cleaned !== true ? (
        <Text style={[styles.facts, { color: colors.homeMuted }]}>The photo isn't cleaned yet: Approve confirms the match, and the photo waits for clean-up.</Text>
      ) : null}

      {others.length ? (
        <View style={[styles.box, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
          <Text style={[styles.boxTitle, { color: colors.homeInk }]}>Other suggestions</Text>
          {others.map((s) => (
            <Text key={s.pinhuntId} style={[styles.boxText, { color: colors.homeMuted }]} numberOfLines={1}>
              {s.title ?? s.pinhuntId}{s.confidence !== null ? ` · ${Math.round(s.confidence * 100)}%` : ''}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** #929: the whole board a collector's photo came from, so the crop can be judged in context. */
function BoardContext({ uri }: { uri: string | null }) {
  const colors = useColors();
  return (
    <View testID="board-context" style={[styles.box, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
      <Text style={[styles.boxTitle, { color: colors.homeInk }]}>Sent from their board</Text>
      {uri ? (
        <View style={[styles.board, { backgroundColor: colors.homeLine }]}>
          <Image source={{ uri }} style={StyleSheet.absoluteFill} resizeMode="contain" accessibilityLabel="Their whole board" />
        </View>
      ) : (
        <Text style={[styles.boxText, { color: colors.homeMuted }]}>The board has been deleted (boards are kept for 30 days).</Text>
      )}
    </View>
  );
}

// ─── Buttons ──────────────────────────────────────────────────────────────────

function Buttons({ item, onReject, onMiddle, onApprove }: { item: ReviewItem; onReject: () => void; onMiddle: () => void; onApprove: () => void }) {
  const colors = useColors();
  const spec = specFor(item);
  const approve = approveFor(item);
  const reject = rejectFor(item);
  const middleLabel = spec.middle.kind === 'open' ? spec.middle.label : 'Different pin';
  return (
    <View style={styles.buttons}>
      <TouchableOpacity testID="reject" onPress={onReject} accessibilityRole="button" accessibilityLabel={reject.label}
        accessibilityHint={reject.hint} style={[styles.btn, { backgroundColor: colors.destructive + '14', opacity: reject.run ? 1 : 0.5 }]}>
        <Text style={[styles.btnLabel, { color: colors.destructive }]}>{reject.label}</Text>
      </TouchableOpacity>
      <TouchableOpacity testID="middle" onPress={onMiddle} accessibilityRole="button" accessibilityLabel={middleLabel}
        style={[styles.btn, { backgroundColor: colors.homeAqua }]}>
        <Text style={[styles.btnLabel, { color: colors.homeCoralDeep }]}>{middleLabel}</Text>
      </TouchableOpacity>
      <TouchableOpacity testID="approve" onPress={onApprove} accessibilityRole="button" accessibilityLabel={approve.label}
        accessibilityHint={approve.hint} style={[styles.btn, { backgroundColor: colors.owned, opacity: approve.run ? 1 : 0.5 }]}>
        <Text style={[styles.btnLabel, { color: '#FFFFFF' }]}>{approve.label}</Text>
      </TouchableOpacity>
    </View>
  );
}

function RejectReasons({ reasons, onPick, onCancel }: { reasons: string[]; onPick: (reason: string | null) => void; onCancel: () => void }) {
  const colors = useColors();
  return (
    <View style={{ gap: spacing.sm }}>
      <Text style={[styles.boxTitle, { color: colors.homeInk }]}>Why? (shown to them where it applies)</Text>
      <View style={styles.reasonWrap}>
        {reasons.map((r) => (
          <Pressable key={r} testID={`reason-${r}`} onPress={() => onPick(r)} accessibilityRole="button"
            style={[styles.reason, { backgroundColor: colors.destructive + '14' }]}>
            <Text style={[styles.reasonLabel, { color: colors.destructive }]}>{r}</Text>
          </Pressable>
        ))}
        <Pressable testID="reason-none" onPress={() => onPick(null)} accessibilityRole="button" style={[styles.reason, { backgroundColor: colors.homeAqua }]}>
          <Text style={[styles.reasonLabel, { color: colors.homeInk }]}>No reason</Text>
        </Pressable>
      </View>
      <Pressable onPress={onCancel} accessibilityRole="button" style={styles.cancel}>
        <Text style={[styles.reasonLabel, { color: colors.homeMuted }]}>Cancel</Text>
      </Pressable>
    </View>
  );
}

// ─── Different pin ────────────────────────────────────────────────────────────

/**
 * Other suggestions first, then the Bulk Image Matcher's own catalogue search
 * (GET /admin/bulk-images/search), so a PHUK id or a pasted Pin & Pop link
 * works here as it does there.
 */
function DifferentPin({ visible, item, token, onClose, onUse }: { visible: boolean; item: ReviewItem; token: string | null; onClose: () => void; onUse: (pin: Suggestion) => void }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState('');
  const [pick, setPick] = useState<PinPick | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const suggestions = (item.context.suggestions ?? []).filter((s) => s.pinhuntId !== item.pin?.pinhuntId);
  const q = query.trim();
  const rows = q ? (pick?.pins ?? []) : suggestions;

  useEffect(() => { if (!visible) { setQuery(''); setPick(null); setSearchError(null); } }, [visible]);

  useEffect(() => {
    if (!token || q.length < 2) { setPick(null); setSearching(false); return; }
    let live = true;
    setSearching(true);
    const t = setTimeout(() => {
      searchCatalogue(token, q)
        .then((r) => { if (live) { setPick(r); setSearchError(null); } })
        .catch((e) => { if (live) { setPick(null); setSearchError(e instanceof Error ? e.message : 'Search failed.'); } })
        .finally(() => { if (live) setSearching(false); });
    }, PICK_SEARCH_DELAY_MS);
    return () => { live = false; clearTimeout(t); };
  }, [token, q]);

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: colors.homeBackground, paddingTop: Platform.OS === 'web' ? 16 : 20, paddingBottom: insets.bottom }}>
        <View style={[styles.header, { paddingHorizontal: spacing.lg }]}>
          <Text style={[styles.heading, { color: colors.homeInk }]}>Which pin is it?</Text>
          <Pressable onPress={onClose} accessibilityRole="button" hitSlop={12}>
            <Text style={[styles.undo, { color: colors.homeCoral }]}>Cancel</Text>
          </Pressable>
        </View>
        <View style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.sm }}>
          <TextInput
            testID="pin-search"
            value={query}
            onChangeText={setQuery}
            placeholder="Name, set, PHUK id or Pin & Pop link"
            placeholderTextColor={colors.homeMuted}
            autoCorrect={false}
            style={[styles.search, { color: colors.homeInk, backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
          />
        </View>
        <ScrollView contentContainerStyle={{ paddingHorizontal: spacing.lg, gap: spacing.sm, paddingBottom: spacing.lg }} keyboardShouldPersistTaps="handled">
          {!query.trim() ? <Text style={[styles.boxTitle, { color: colors.homeMuted }]}>{suggestions.length ? 'Other suggestions' : 'Search for the right pin.'}</Text> : null}
          {searching ? <ActivityIndicator color={colors.homeCoral} /> : null}
          {q && searchError ? <Text testID="pick-error" style={[styles.facts, { color: colors.destructive }]}>{searchError}</Text> : null}
          {q && pick?.pinAndPopLink ? (
            <Text testID="pick-pinandpop" style={[styles.facts, { color: colors.homeInk }]}>
              {pick.pinAndPopLink.found
                ? `Pin & Pop #${pick.pinAndPopLink.id} is this catalogue pin. Check it, then use it.`
                : `Pin & Pop #${pick.pinAndPopLink.id} isn't linked to any catalogue pin yet, so this pin is probably missing from the catalogue. Reject or skip it for now.`}
            </Text>
          ) : null}
          {rows.map((p) => (
            <Pressable key={p.pinhuntId} testID={`use-${p.pinhuntId}`} onPress={() => onUse(p)} accessibilityRole="button"
              accessibilityLabel={`Use ${p.title ?? p.pinhuntId}`}
              style={[styles.pickRow, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
              <View style={[styles.pickImg, { backgroundColor: colors.homeAqua }]}>
                {p.imageUrl ? <Image source={{ uri: p.imageUrl }} style={StyleSheet.absoluteFill} resizeMode="contain" /> : null}
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.pickTitle, { color: colors.homeInk }]} numberOfLines={2}>{p.title ?? p.pinhuntId}</Text>
                <Text style={[styles.facts, { color: colors.homeMuted }]}>{p.pinhuntId}{p.collection ? ` · ${p.collection}` : ''}{p.confidence !== null ? ` · ${Math.round(p.confidence * 100)}%` : ''}</Text>
              </View>
              <Feather name="chevron-right" size={16} color={colors.homeMuted} />
            </Pressable>
          ))}
          {q && !searching && !searchError && !pick?.pinAndPopLink && !rows.length ? <Text style={[styles.facts, { color: colors.homeMuted }]}>No pins found.</Text> : null}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  header:     { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, paddingTop: spacing.md, paddingBottom: spacing.sm },
  heading:    { flex: 1, fontSize: 20, fontFamily: 'Inter_700Bold' },
  undo:       { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  chips:      { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  chip:       { paddingHorizontal: 12, paddingVertical: 7, borderRadius: radius.pill },
  chipLabel:  { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  notice:     { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginHorizontal: spacing.lg, padding: spacing.md, borderWidth: 1, borderRadius: radius.md },
  noticeText: { flex: 1, fontSize: 13, fontFamily: 'Inter_400Regular' },
  center:     { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.xl },
  doneText:   { fontSize: 16, fontFamily: 'Inter_600SemiBold', textAlign: 'center' },
  doneBtn:    { paddingHorizontal: 20, paddingVertical: 12, borderRadius: radius.lg, borderWidth: 1 },
  pair:       { flexDirection: 'row', gap: spacing.sm },
  tile:       { flex: 1, borderWidth: 1, borderRadius: radius.lg, padding: 6, gap: 4 },
  tileImg:    { aspectRatio: 1, borderRadius: radius.md, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  tileLabel:  { fontSize: 11, fontFamily: 'Inter_600SemiBold', paddingHorizontal: 4 },
  cardTitle:  { fontSize: 20, fontFamily: 'Inter_700Bold' },
  facts:      { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 19 },
  box:        { borderWidth: 1, borderRadius: radius.md, padding: spacing.md, gap: 4 },
  boxTitle:   { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  boxText:    { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 19 },
  board:      { width: '100%', aspectRatio: 4 / 3, borderRadius: radius.sm, overflow: 'hidden', marginTop: 4 },
  bar:        { paddingHorizontal: spacing.lg, paddingTop: spacing.md, borderTopWidth: StyleSheet.hairlineWidth },
  buttons:    { flexDirection: 'row', gap: spacing.sm },
  btn:        { flex: 1, minHeight: 64, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  btnLabel:   { fontSize: 15, fontFamily: 'Inter_600SemiBold', textAlign: 'center' },
  reasonWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  reason:     { paddingHorizontal: 14, paddingVertical: 12, borderRadius: radius.pill, minHeight: 44, justifyContent: 'center' },
  reasonLabel:{ fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  cancel:     { alignSelf: 'center', paddingVertical: 10, paddingHorizontal: 20 },
  toastWrap:  { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  toast:      { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: 16, paddingVertical: 10, borderRadius: radius.pill, maxWidth: '90%' },
  toastText:  { flexShrink: 1, fontSize: 13, fontFamily: 'Inter_500Medium' },
  toastUndo:  { fontSize: 13, fontFamily: 'Inter_700Bold', textDecorationLine: 'underline' },
  batchLink:  { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1, borderRadius: radius.md, minHeight: 44 },
  batchLabel: { flex: 1, fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  search:     { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, fontFamily: 'Inter_400Regular' },
  pickRow:    { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: 10, borderWidth: 1, borderRadius: radius.md, minHeight: 64 },
  pickImg:    { width: 52, height: 52, borderRadius: radius.sm, overflow: 'hidden' },
  pickTitle:  { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
});
