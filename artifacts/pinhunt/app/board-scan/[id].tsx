/**
 * A collector's board scan (#924): follows the matching on the server
 * (GET /scan/board/:id, #923) and shows the pins in three groups (#922):
 * Matched, Matched but needs a photo, and Not sure.
 *
 * Adding uses the collection's own Owned / For Trade / ISO states
 * (planBoardAdd: ISO never takes a pin out of Owned or For Trade). "Send this
 * photo" turns a crop into a pending contributed photo after the same rights
 * tick as any contribution; it is reviewed, never published straight away.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useAuth } from '@/context/AuthContext';
import { useCollection } from '@/context/CollectionContext';
import { ScreenContainer } from '@/components/ui/ScreenContainer';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useToast } from '@/components/ui/Toast';
import { BoardFailureView, BoardProgress, BoardResults } from '@/components/boardScan/BoardScanViews';
import {
  BOARD_POLL_MS,
  BOARD_STATUS_LABEL,
  boardFailure,
  boardProgress,
  boardStillProcessing,
  getBoardScan,
  groupBoardPins,
  planBoardAdd,
  sendBoardCrop,
  sendFailureMessage,
  type BoardAddStatus,
  type BoardFailure,
  type BoardView,
} from '@/utils/boardScan';
import { forgetBoard } from '@/lib/recentBoardScans';
import { cropForAddPin, deleteCachedCrops } from '@/utils/boardCrop';
import { useFeature } from '@/hooks/useFeature';
import { FeatureOffRedirect } from '@/components/FeatureOffRedirect';

export default function BoardScanResults() {
  // A link to a board can't open it with the feature off (as on the start screen).
  const feature = useFeature('collector_board_scan');
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const { session } = useAuth();
  const token = session?.access_token;
  const userId = session?.user?.id;
  const { collection, setStatuses } = useCollection();

  const [view, setView] = useState<BoardView | null>(null);
  const [failure, setFailure] = useState<BoardFailure | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<BoardAddStatus>('owned');
  const [sending, setSending] = useState<string | null>(null);
  const [confirmSend, setConfirmSend] = useState<string | null>(null);
  /** Board pins already offered for ticking, so a later poll doesn't re-tick one the collector unticked. */
  const offered = useRef<Set<string>>(new Set());
  /** Crops copied to the cache for Add Pin; deleted once this screen is back in front, or closes. */
  const cachedCrops = useRef<Set<string>>(new Set());

  // Add Pin makes its own compressed copy, so by the time this screen is in
  // front again (or has closed) the cached crop is no longer needed.
  useFocusEffect(useCallback(() => {
    const done = [...cachedCrops.current];
    cachedCrops.current.clear();
    void deleteCachedCrops(done);
  }, []));
  useEffect(() => () => { void deleteCachedCrops(cachedCrops.current); }, []);

  const load = useCallback(async () => {
    // Nothing is fetched until the flag is known to be on.
    if (!token || !id || !feature.enabled) return null;
    try {
      const next = await getBoardScan(String(id), token);
      setView(next);
      setFailure(null);
      return next;
    } catch (err) {
      const f = boardFailure(err);
      // A board that's gone (deleted after 30 days) leaves the recent list.
      if (f.kind === 'gone') void forgetBoard(userId, String(id));
      setFailure(f);
      return null;
    }
  }, [id, token, userId, feature.enabled]);

  // Poll while the board is processing, only while this screen is in front.
  useFocusEffect(useCallback(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      const next = await load();
      if (live && next && boardStillProcessing(next)) timer = setTimeout(tick, BOARD_POLL_MS);
    };
    void tick();
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [load]));

  const groups = useMemo(() => groupBoardPins(view?.pins ?? [], chosen), [view, chosen]);
  const statusOf = useCallback((pinId: string) => collection[pinId]?.status, [collection]);

  // Tick each newly matched pin that isn't in the collection yet.
  useEffect(() => {
    const fresh = [...groups.matched, ...groups.needsPhoto].filter((m) => !offered.current.has(m.pin.id));
    if (!fresh.length) return;
    for (const m of fresh) offered.current.add(m.pin.id);
    const tick = fresh.filter((m) => {
      const now = statusOf(m.match.pinId);
      return !chosen[m.pin.id] && (!now || now === 'none');
    });
    if (tick.length) setSelected((s) => new Set([...s, ...tick.map((m) => m.pin.id)]));
  }, [groups, chosen, statusOf]);

  const toggle = (key: string) => setSelected((s) => {
    const next = new Set(s);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const add = () => {
    const picked = [...groups.matched, ...groups.needsPhoto].filter((m) => selected.has(m.pin.id));
    const plan = planBoardAdd(picked.map((m) => m.match.pinId), status, statusOf);
    if (plan.apply.length) setStatuses(plan.apply, status);
    setSelected(new Set());
    const label = BOARD_STATUS_LABEL[status];
    const parts = [
      plan.apply.length ? `Added ${plan.apply.length} as ${label}.` : null,
      plan.unchanged.length ? `${plan.unchanged.length} already ${label}.` : null,
      plan.alreadyHeld.length ? `${plan.alreadyHeld.length} already in your collection, so not added to ISO.` : null,
      plan.keptForTrade.length ? `${plan.keptForTrade.length} already For Trade, kept there.` : null,
    ].filter(Boolean);
    toast.show({ message: parts.join(' ') || 'Nothing to add.' });
  };

  const send = async (key: string) => {
    const item = groups.needsPhoto.find((m) => m.pin.id === key);
    if (!item || !token || !id) return;
    setSending(key);
    try {
      await sendBoardCrop(String(id), key, item.match.pinId, token);
      toast.show({ message: 'Sent for review. Thank you!' });
      await load();
    } catch (err) {
      toast.show({ message: sendFailureMessage(err) });
    } finally {
      setSending(null);
    }
  };

  const pickGuess = (key: string, pinId: string) => {
    setChosen((c) => ({ ...c, [key]: pinId }));
    setSelected((s) => new Set([...s, key]));
  };

  const suggestMissing = async (key: string) => {
    const pin = view?.pins.find((p) => p.id === key);
    let frontUri: string | undefined;
    if (pin?.cropUrl) frontUri = await cropForAddPin(pin.cropUrl, key).catch(() => undefined);
    if (frontUri && frontUri !== pin?.cropUrl) cachedCrops.current.add(frontUri);
    router.push({ pathname: '/add-pin', params: frontUri ? { frontUri } : {} });
  };

  if (!feature.loading && !feature.enabled) return <FeatureOffRedirect />;

  if (failure && !view) {
    return (
      <ScreenContainer edges={{ top: false }}>
        <BoardFailureView
          failure={failure}
          onRetry={() => { setFailure(null); void load(); }}
          secondary={{ label: 'Scan another board', icon: 'grid', onPress: () => router.replace('/board-scan') }}
        />
      </ScreenContainer>
    );
  }

  if (view?.board.status === 'failed') {
    return (
      <ScreenContainer edges={{ top: false }}>
        <BoardFailureView
          failure={{ kind: 'server', title: "Couldn't read your board", message: 'Something went wrong on our side. Please try the photo again, or another photo of the board.', retry: false }}
          secondary={{ label: 'Scan the board again', icon: 'camera', onPress: () => router.replace('/board-scan') }}
        />
      </ScreenContainer>
    );
  }

  if (!view || boardStillProcessing(view)) {
    const p = boardProgress(view);
    return (
      <ScreenContainer edges={{ top: false }}>
        <BoardProgress imageUrl={view?.board.imageUrl ?? null} found={p.found} checked={p.checked} onLeave={() => router.back()} />
      </ScreenContainer>
    );
  }

  const inCollection = (pinId: string) => {
    const s = statusOf(pinId);
    return s && s !== 'none' ? BOARD_STATUS_LABEL[s as BoardAddStatus] : null;
  };
  const notices = [
    view.board.pinLimitReached ? `We looked at the first ${view.board.maxPins} pins. For the rest, scan the other part of the board.` : null,
    view.board.costLimitReached ? 'Some pins weren’t checked because this board reached its scanning limit. They’re under Not sure.' : null,
  ].filter((t): t is string => !!t);

  return (
    <ScreenContainer edges={{ top: false, bottom: false }}>
      <BoardResults
        matched={groups.matched.map(({ pin, match }) => ({
          key: pin.id, name: match.title, set: match.collection, imageUrl: match.imageUrl,
          selected: selected.has(pin.id), inCollection: inCollection(match.pinId),
        }))}
        needsPhoto={groups.needsPhoto.map(({ pin, match }) => ({
          key: pin.id, name: match.title, set: match.collection, imageUrl: pin.cropUrl,
          selected: selected.has(pin.id), inCollection: inCollection(match.pinId),
          sent: pin.sent, sending: sending === pin.id,
        }))}
        notSure={groups.notSure.map(({ pin, guesses }) => ({
          key: pin.id, cropUrl: pin.cropUrl,
          guesses: guesses.map((g) => ({ pinId: g.pinId, label: g.collection ? `${g.title} · ${g.collection}` : g.title })),
        }))}
        notices={notices}
        status={status}
        onStatus={setStatus}
        onToggle={toggle}
        onSend={(key) => setConfirmSend(key)}
        onPick={pickGuess}
        onNone={(key) => void suggestMissing(key)}
        onAdd={add}
      />
      <ConfirmDialog
        visible={!!confirmSend}
        title="Send this photo?"
        message="I took this photo and PinHunt can use it as this pin's public photo. A moderator checks it before it goes live."
        confirmLabel="Send photo"
        onCancel={() => setConfirmSend(null)}
        onConfirm={() => { const key = confirmSend; setConfirmSend(null); if (key) void send(key); }}
      />
    </ScreenContainer>
  );
}
