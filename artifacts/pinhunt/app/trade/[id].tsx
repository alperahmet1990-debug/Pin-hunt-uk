/**
 * Trade Chat screen — messages, status controls, and post-trade rating.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ActivityIndicator,
  Alert,
  AppState,
  KeyboardAvoidingView,
  useWindowDimensions,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Button } from '@/components/ui/Button';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { useMarketplace } from '@/hooks/useMarketplace';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { radius, spacing } from '@/constants/theme';
import {
  isDismissedValue,
  persistBannerDismissal,
  tradeBannerDismissalKey,
} from '@/utils/tradeBannerDismissals';
import { isAlreadyRatedError, otherSideTracking, otherUserIdFor, ownSideTracking, sendFailureLine, tradeActionsFor, tradeStatusLabel } from '@/utils/tradeActions';
import { useBlockedUsers } from '@/context/BlockedUsersContext';
import type { PotentialTradePin, Trade, TradeMessage, TradeStatus } from '@workspace/pin-repository';
import { Avatar } from '@/components/Avatar';
import { PinImage } from '@/components/ui/PinImage';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { TradeItemsCard } from '@/components/TradeItemsCard';
import { TradeValueComparison } from '@/components/TradeValueComparison';
import { tradeTimeline } from '@/utils/tradeTimeline';
import { TradePinsSheet } from '@/components/TradePinsSheet';
import { TradeCollectionUpdateSheet } from '@/components/TradeCollectionUpdateSheet';
import { useCollection } from '@/context/CollectionContext';
import { useToast } from '@/components/ui/Toast';
import { collectionUpdateAppliedKey, collectionUpdateOfferedKey, collectionUpdateRows, planCollectionUpdate } from '@/utils/tradeCollectionUpdate';
import { usePinCatalogue } from '@/context/PinCatalogueContext';
import { choiceKey, matchPinChoices, mergeChoices, sideFor, toTradeItemInputs, tradeHasPins, tradeItemChoices } from '@/utils/tradeItems';
import { formatDate } from '@/utils/format';
import { useFormatMarket } from '@/hooks/useFormatMarket';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function statusColor(status: TradeStatus, colors: ReturnType<typeof useColors>): string {
  switch (status) {
    case 'pending': return colors.homeSandInk;
    case 'accepted': return colors.forTrade;
    case 'rejected': return colors.destructive;
    case 'completed': return colors.owned;
    case 'cancelled': return colors.homeMuted;
    case 'problem': return colors.destructive;
  }
}

// ─── Potential match banner ───────────────────────────────────────────────────

function PotentialMatchBanner({
  pins,
  colors,
  onDismiss,
  onPinPress,
}: {
  pins: PotentialTradePin[];
  colors: ReturnType<typeof useColors>;
  onDismiss: () => void;
  onPinPress: (pinhuntId: string) => void;
}) {
  // Starts collapsed: on a small phone it would otherwise fill the screen.
  const [collapsed, setCollapsed] = useState(true);

  const theyHave = pins.filter(p => p.direction === 'they_have_i_want');
  const iHave    = pins.filter(p => p.direction === 'i_have_they_want');

  return (
    <View style={[bannerStyles.container, { backgroundColor: colors.homeCoral + '12', borderColor: colors.homeCoral + '40' }]}>
      {/* Header row */}
      <View style={bannerStyles.header}>
        <View style={bannerStyles.headerLeft}>
          <Feather name="shuffle" size={14} color={colors.homeCoral} />
          <Text style={[bannerStyles.headerTitle, { color: colors.homeCoral }]}>Potential match</Text>
          <Text style={[bannerStyles.headerCount, { color: colors.homeCoral + 'BB' }]}>
            {pins.length} pin{pins.length !== 1 ? 's' : ''}
          </Text>
        </View>
        <View style={bannerStyles.headerActions}>
          <TouchableOpacity onPress={() => setCollapsed(c => !c)} hitSlop={{ top: 14, bottom: 14, left: 14, right: 14 }} accessibilityRole="button" accessibilityLabel={collapsed ? 'Show matching pins' : 'Hide matching pins'} accessibilityState={{ expanded: !collapsed }}>
            <Feather name={collapsed ? 'chevron-down' : 'chevron-up'} size={16} color={colors.homeCoral} />
          </TouchableOpacity>
          <TouchableOpacity onPress={onDismiss} hitSlop={{ top: 14, bottom: 14, left: 14, right: 14 }} style={{ marginLeft: spacing.md }} accessibilityRole="button" accessibilityLabel="Dismiss matching pins">
            <Feather name="x" size={16} color={colors.homeMuted} />
          </TouchableOpacity>
        </View>
      </View>

      {/* Pin lists */}
      {!collapsed && (
        <View style={{ gap: spacing.sm + 2 }}>
          {theyHave.length > 0 && (
            <View style={{ gap: spacing.xs + 2 }}>
              <Text style={[bannerStyles.groupLabel, { color: colors.homeMuted }]}>They have · you want</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={bannerStyles.pinRow}>
                {theyHave.map(pin => (
                  <TouchableOpacity
                    key={pin.pinId}
                    onPress={() => onPinPress(pin.pinhuntId)}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityLabel={pin.title}
                    style={[bannerStyles.pinCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
                  >
                    {pin.imageUrl ? (
                      <PinImage source={{ uri: pin.imageUrl }} style={bannerStyles.pinImage} contentFit="cover" />
                    ) : (
                      <View style={[bannerStyles.pinImagePlaceholder, { backgroundColor: colors.homeAqua }]}>
                        <Feather name="image" size={18} color={colors.homeMuted} />
                      </View>
                    )}
                    <Text style={[bannerStyles.pinTitle, { color: colors.homeInk }]} numberOfLines={2}>
                      {pin.title}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>
          )}

          {iHave.length > 0 && (
            <View style={{ gap: spacing.xs + 2 }}>
              <Text style={[bannerStyles.groupLabel, { color: colors.homeMuted }]}>You have · they want</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={bannerStyles.pinRow}>
                {iHave.map(pin => (
                  <TouchableOpacity
                    key={pin.pinId}
                    onPress={() => onPinPress(pin.pinhuntId)}
                    activeOpacity={0.8}
                    accessibilityRole="button"
                    accessibilityLabel={pin.title}
                    style={[bannerStyles.pinCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
                  >
                    {pin.imageUrl ? (
                      <PinImage source={{ uri: pin.imageUrl }} style={bannerStyles.pinImage} contentFit="cover" />
                    ) : (
                      <View style={[bannerStyles.pinImagePlaceholder, { backgroundColor: colors.homeAqua }]}>
                        <Feather name="image" size={18} color={colors.homeMuted} />
                      </View>
                    )}
                    <Text style={[bannerStyles.pinTitle, { color: colors.homeInk }]} numberOfLines={2}>
                      {pin.title}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>
          )}
        </View>
      )}
    </View>
  );
}

const bannerStyles = StyleSheet.create({
  container:       { margin: spacing.sm + 2, borderWidth: 1, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm + 2 },
  header:          { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerLeft:      { flexDirection: 'row', alignItems: 'center', gap: spacing.xs + 2 },
  headerTitle:     { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  headerCount:     { fontSize: 12, fontFamily: 'Inter_400Regular' },
  headerActions:   { flexDirection: 'row', alignItems: 'center' },
  groupLabel:      { fontSize: 11, fontFamily: 'Inter_500Medium', textTransform: 'uppercase', letterSpacing: 0.4 },
  pinRow:          { gap: spacing.sm, paddingRight: spacing.xs },
  pinCard:         { width: 80, borderRadius: radius.sm, borderWidth: 1, overflow: 'hidden', gap: spacing.xs, paddingBottom: spacing.xs + 2 },
  pinImage:        { width: 80, height: 80 },
  pinImagePlaceholder: { width: 80, height: 80, alignItems: 'center', justifyContent: 'center' },
  pinTitle:        { fontSize: 11, fontFamily: 'Inter_400Regular', paddingHorizontal: 5, lineHeight: 14 },
});

// ─── Rating modal ─────────────────────────────────────────────────────────────

function RatingPrompt({ tradeId, onDone, onRated, colors, repo, userId }: {
  tradeId: string;
  onDone: () => void;
  /** The collector has a rating on this trade now (just sent, or sent before). */
  onRated: () => void;
  colors: ReturnType<typeof useColors>;
  repo: ReturnType<typeof useMarketplace>['repo'];
  userId: string | null;
}) {
  const [comment, setComment]   = useState('');
  const [saving,  setSaving]    = useState(false);
  const [done,    setDone]      = useState<'rated' | 'already' | null>(null);

  const submit = async (isPositive: boolean) => {
    if (!repo || !userId) return;
    try {
      setSaving(true);
      await repo.createTradeRating({
        tradeId,
        isPositive,
        comment: comment.trim() || undefined,
      });
      setDone('rated');
      onRated();
    } catch (e) {
      // One rating per collector per trade: a second one is refused (trade_rate,
      // migration 058), e.g. one sent from another device. Treat it as rated.
      if (isAlreadyRatedError(e)) {
        setDone('already');
        onRated();
        return;
      }
      Alert.alert('Rating failed', e instanceof Error ? e.message : 'Try again.');
    } finally {
      setSaving(false);
    }
  };

  if (done) {
    return (
      <View style={[styles.ratingBox, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
        <Text style={[styles.ratingTitle, { color: colors.homeInk }]}>
          {done === 'already' ? "You've already rated this trade." : 'Rating submitted! 👍'}
        </Text>
        <TouchableOpacity onPress={onDone} style={{ padding: spacing.sm }} accessibilityRole="button">
          <Text style={{ color: colors.homeCoral, fontFamily: 'Inter_500Medium', textAlign: 'center' }}>Done</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={[styles.ratingBox, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
      <Text style={[styles.ratingTitle, { color: colors.homeInk }]}>Rate this trade</Text>
      <Text style={[styles.ratingSub, { color: colors.homeMuted }]}>
        How was your experience with this trader?
      </Text>
      <TextInput
        value={comment}
        maxLength={500}
        onChangeText={setComment}
        placeholder="Optional comment…"
        placeholderTextColor={colors.homeMuted}
        style={[styles.ratingInput, { color: colors.homeInk, borderColor: colors.homeLine, backgroundColor: colors.homeAqua }]}
        multiline
      />
      {saving ? (
        <ActivityIndicator color={colors.homeCoral} />
      ) : (
        <View style={styles.ratingBtns}>
          <TouchableOpacity
            onPress={() => submit(false)}
            activeOpacity={0.85}
            accessibilityRole="button"
            style={[styles.ratingBtn, { backgroundColor: colors.destructive + '18', borderColor: colors.destructive + '55' }]}
          >
            <Feather name="thumbs-down" size={18} color={colors.destructive} />
            <Text style={[styles.ratingBtnLabel, { color: colors.destructive }]}>Negative</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => submit(true)}
            activeOpacity={0.85}
            accessibilityRole="button"
            style={[styles.ratingBtn, { backgroundColor: colors.owned + '18', borderColor: colors.owned + '55' }]}
          >
            <Feather name="thumbs-up" size={18} color={colors.owned} />
            <Text style={[styles.ratingBtnLabel, { color: colors.owned }]}>Positive</Text>
          </TouchableOpacity>
        </View>
      )}
      <TouchableOpacity onPress={onDone} style={{ padding: spacing.sm }} accessibilityRole="button">
        <Text style={[styles.skipLabel, { color: colors.homeMuted }]}>Skip rating</Text>
      </TouchableOpacity>
    </View>
  );
}

// ─── Message bubble ───────────────────────────────────────────────────────────

function MessageBubble({ msg, isMe, colors }: {
  msg: TradeMessage; isMe: boolean; colors: ReturnType<typeof useColors>;
}) {
  const market = useFormatMarket();
  return (
    <View style={[styles.bubbleRow, isMe && styles.bubbleRowMe]}>
      <View style={[
        styles.bubble,
        { backgroundColor: isMe ? colors.homeCoral : colors.homeSurface, borderColor: colors.homeLine },
        isMe && styles.bubbleMe,
      ]}>
        <Text style={[styles.bubbleText, { color: isMe ? colors.homeSurface : colors.homeInk }]}>
          {msg.message}
        </Text>
        <Text style={[styles.bubbleTime, { color: isMe ? colors.homeSurface + '99' : colors.homeMuted }]}>
          {formatDate(msg.createdAt, 'time', { market })}
        </Text>
      </View>
    </View>
  );
}

// ─── Main screen ──────────────────────────────────────────────────────────────

export default function TradeScreen() {
  const market = useFormatMarket();
  const { id }  = useLocalSearchParams<{ id: string }>();
  const colors  = useColors();
  const insets  = useSafeAreaInsets();
  const router  = useRouter();
  const { repo, userId } = useMarketplace();

  const { isBlocked } = useBlockedUsers();
  const { height: windowHeight } = useWindowDimensions();
  const [trade,          setTrade]          = useState<Trade | null>(null);
  const [loading,        setLoading]        = useState(true);
  const [error,          setError]          = useState<string | null>(null);
  const [msgText,        setMsgText]        = useState('');
  const [sending,        setSending]        = useState(false);
  const [actioning,      setActioning]      = useState(false);
  const [showRating,     setShowRating]     = useState(false);
  // Whether this collector has rated the trade: null until known. Rate this
  // Trade and the prompt are only offered when it's false.
  const [hasRated,       setHasRated]       = useState<boolean | null>(null);
  const [carrier,        setCarrier]        = useState('');
  const [tracking,       setTracking]       = useState('');
  const [reportOpen,     setReportOpen]     = useState(false);
  // In-app confirmations: Alert.alert callbacks don't run on Expo web
  // (memory: expo-web-action-confirmations).
  const [confirmAction,  setConfirmAction]  = useState<'received' | 'cancel' | 'decline' | null>(null);
  const [reportReason,   setReportReason]   = useState('');
  const [potentialPins,  setPotentialPins]  = useState<PotentialTradePin[]>([]);
  const [editPinsOpen,   setEditPinsOpen]   = useState(false);
  // One conversation per trade (WP1): the trade's chat, when it has one.
  const [chatId,         setChatId]         = useState<string | null | undefined>(undefined);
  const { pins: cataloguePins, ensurePins } = usePinCatalogue();
  // After a completed trade: offer "Update your collection?" once (WP1 step 3).
  // `ready`: don't offer the update on a half-synced collection (QA note on #600).
  const { collection, restoreEntries, ready: collectionReady = true } = useCollection();
  const toast = useToast();
  const [updateSheetOpen, setUpdateSheetOpen] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  // The other collector's @username; null while unknown or unreadable.
  const [otherUsername, setOtherUsername] = useState<string | null>(null);

  // Load persisted dismissal state for this trade
  useEffect(() => {
    if (!id) return;
    AsyncStorage.getItem(tradeBannerDismissalKey(id))
      .then(val => { if (isDismissedValue(val)) setBannerDismissed(true); })
      .catch(() => { /* ignore */ });
  }, [id]);

  const dismissBanner = useCallback(() => {
    setBannerDismissed(true);
    if (id) {
      persistBannerDismissal(id).catch(() => { /* ignore */ });
    }
  }, [id]);
  const scrollRef = useRef<ScrollView>(null);

  const load = useCallback(async () => {
    if (!repo || !id) { setLoading(false); return; }
    try {
      const t = await repo.getTrade(id);
      if (!t) { setError('Trade not found.'); setLoading(false); return; }
      setTrade(t);
      if (typeof repo.getConversationIdForTrade === 'function') {
        repo.getConversationIdForTrade(t.id)
          .then(setChatId)
          .catch(() => setChatId(null));
      } else {
        setChatId(null);
      }
      // Re-fetch potential pins on every load so the banner stays current if
      // either collector adds or removes pins while the chat is open.
      const potentialWith = t.initiatorId === userId ? t.recipientId : t.initiatorId;
      // No matches with a deleted collector ('' id, migration 125).
      if (userId && potentialWith) {
        const otherId = potentialWith;
        repo.getPotentialTrades({ viewerId: userId, collectorId: otherId })
          .then(pins => setPotentialPins(pins))
          .catch(() => { /* silently ignore — banner just won't appear */ });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load trade.');
    } finally {
      setLoading(false);
    }
  }, [repo, id, userId]);

  useEffect(() => { load(); }, [load]);

  // Has this collector rated the trade already (e.g. earlier, or on another
  // device)? Then neither Rate this Trade nor the prompt is offered again.
  const loadedTradeId = trade?.id;
  const tradeCompleted = trade?.status === 'completed';
  useEffect(() => {
    if (!repo || !userId || !loadedTradeId || !tradeCompleted) return;
    let cancelled = false;
    Promise.resolve()
      .then(() => repo.hasRatedTrade(loadedTradeId, userId))
      // A rating sent on this screen wins over an older answer.
      .then(rated => { if (!cancelled) setHasRated(prev => (prev === true ? true : rated)); })
      // Unknown: offer rating as before; the server still refuses a second one.
      .catch(() => { if (!cancelled) setHasRated(prev => prev ?? false); });
    return () => { cancelled = true; };
  }, [repo, userId, loadedTradeId, tradeCompleted]);

  // The other collector's name: read once per trade, not on every reload.
  const otherId = trade ? (trade.initiatorId === userId ? trade.recipientId : trade.initiatorId) : undefined;
  useEffect(() => {
    setOtherUsername(null);
    if (!repo || !otherId || typeof repo.getProfileUsername !== 'function') return;
    let cancelled = false;
    repo.getProfileUsername(otherId)
      .then(name => { if (!cancelled) setOtherUsername(name); })
      .catch(() => { if (!cancelled) setOtherUsername(null); /* fall back to "the other collector" */ });
    return () => { cancelled = true; };
  }, [repo, otherId]);

  // Keep a stable reference to `load` so the realtime subscription below
  // doesn't tear down and resubscribe every time the callback identity changes.
  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; }, [load]);

  // Live updates via Supabase Realtime (replaces the old 10 s poll):
  //  * trade_messages for this trade → new messages appear instantly
  //  * trades row for this trade → status banner/actions update when the
  //    other collector accepts/declines/completes/cancels
  //  * user_pins for either collector → potential-match banner stays current
  // RLS still applies to delivered events, so each collector only receives
  // rows they are allowed to select. Channel is removed on unmount.
  const initiatorId = trade?.initiatorId;
  const recipientId = trade?.recipientId;
  useEffect(() => {
    if (!isSupabaseConfigured || !id || !userId || !initiatorId || !recipientId) return;

    const channel = supabase
      .channel(`trade-chat-${id}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'trade_messages', filter: `trade_id=eq.${id}` },
        () => { loadRef.current(); },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'trades', filter: `id=eq.${id}` },
        () => { loadRef.current(); },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'user_pins', filter: `user_id=in.(${initiatorId},${recipientId})` },
        () => { loadRef.current(); },
      )
      .subscribe(status => {
        // On (re)connect, run one catch-up fetch so anything that happened
        // while the channel was down is picked up.
        if (status === 'SUBSCRIBED') { loadRef.current(); }
      });

    return () => { supabase.removeChannel(channel); };
  }, [id, userId, initiatorId, recipientId]);

  // Realtime sockets are suspended while the app is backgrounded, so events
  // sent during that window are lost. Run one catch-up fetch whenever the app
  // returns to the foreground (no polling).
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') { loadRef.current(); }
    });
    return () => { sub.remove(); };
  }, []);

  const sendMessage = async () => {
    if (!repo || !userId || !trade || !msgText.trim()) return;
    try {
      setSending(true);
      await repo.sendTradeMessage(trade.id, userId, msgText.trim());
      setMsgText('');
      await load();
      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 100);
    } catch (e) {
      Alert.alert('Send failed', sendFailureLine(e));
    } finally {
      setSending(false);
    }
  };

  const runAction = async (action: () => Promise<Trade>): Promise<boolean> => {
    if (!repo || !trade) return false;
    try {
      setActioning(true);
      const updated = await action();
      await load();
      if (updated.status === 'completed' && hasRated !== true) setShowRating(true);
      return true;
    } catch (e) {
      Alert.alert('Error', e instanceof Error ? e.message : 'Try again.');
      return false;
    } finally {
      setActioning(false);
    }
  };

  const markPosted = async () => {
    if (!repo || !trade) return;
    if (await runAction(() => repo.markTradePosted(trade.id, { carrier, tracking }))) {
      setCarrier('');
      setTracking('');
    }
  };

  const submitProblem = async () => {
    if (!repo || !trade) return;
    const reason = reportReason.trim();
    if (await runAction(() => repo.reportTradeProblem(trade.id, reason))) {
      setReportOpen(false);
      setReportReason('');
    }
  };

  const isInitiator = trade?.initiatorId === userId;
  const isRecipient = trade?.recipientId === userId;
  const messages    = trade?.messages ?? [];
  const actions     = trade ? tradeActionsFor(trade, userId) : null;
  const canMessage  = !!actions?.canMessage && !isBlocked(otherUserIdFor(trade, userId));
  const theirTracking = trade ? otherSideTracking(trade, userId) : undefined;
  const yourTracking  = trade ? ownSideTracking(trade, userId) : undefined;
  const botPad      = Platform.OS === 'web' ? 24 : insets.bottom + 8;

  // The agreed pins (migration 070) replace the live match guess once there
  // are any. A trade from before 070 has none, so it still shows the match.
  const items = trade?.items ?? [];
  const hasPins = tradeHasPins(items);
  const canEditPins = trade?.status === 'pending' && (isInitiator || isRecipient);
  // Value totals per side (valuation UI): each pin with its agreed quantity.
  const valueSides = useMemo(() => {
    const side = (want: 'give' | 'get') => items
      .filter(i => i.pinhuntId && sideFor(i.direction, isInitiator) === want)
      .map(i => ({ pinhuntId: i.pinhuntId as string, qty: i.quantity }));
    return { give: side('give'), get: side('get') };
  }, [items, isInitiator]);
  const updateRows = useMemo(
    () => (trade?.status === 'completed' ? collectionUpdateRows(items, isInitiator, collection) : []),
    [trade?.status, items, isInitiator, collection],
  );
  const hasUpdateRows = updateRows.length > 0;
  const tradeIdForOffer = trade?.id;
  const completed = trade?.status === 'completed';
  // 'applied': this trade's update is in the collection (until Undo), so it
  // can't be applied twice. Read from storage before anything is offered.
  const [updateApplied, setUpdateApplied] = useState<boolean | null>(null);
  useEffect(() => {
    if (!completed || !hasUpdateRows || !userId || !tradeIdForOffer) return;
    let cancelled = false;
    Promise.all([
      AsyncStorage.getItem(collectionUpdateAppliedKey(userId, tradeIdForOffer)),
      AsyncStorage.getItem(collectionUpdateOfferedKey(userId, tradeIdForOffer)),
    ])
      .then(([applied, answered]) => {
        if (cancelled) return;
        setUpdateApplied(!!applied);
        // Offered by itself until the collector answers it (update or Not Now),
        // and only once their collection has synced.
        if (!applied && !answered && collectionReady) setUpdateSheetOpen(true);
      })
      .catch(() => { if (!cancelled) setUpdateApplied(false); });
    return () => { cancelled = true; };
  }, [completed, hasUpdateRows, userId, tradeIdForOffer, collectionReady]);
  const rememberAnswered = () => {
    if (userId && tradeIdForOffer) {
      AsyncStorage.setItem(collectionUpdateOfferedKey(userId, tradeIdForOffer), new Date().toISOString()).catch(() => {});
    }
  };
  const closeCollectionUpdate = () => {
    setUpdateSheetOpen(false);
    rememberAnswered();
  };
  const applyCollectionUpdate = (ticked: Set<string>) => {
    const { apply, undo } = planCollectionUpdate(updateRows, ticked, collection);
    setUpdateSheetOpen(false);
    rememberAnswered();
    if (apply.length === 0 || !userId || !tradeIdForOffer) return;
    const appliedKey = collectionUpdateAppliedKey(userId, tradeIdForOffer);
    restoreEntries(apply);
    setUpdateApplied(true);
    AsyncStorage.setItem(appliedKey, new Date().toISOString()).catch(() => {});
    toast.show({
      message: 'Collection updated',
      action: {
        label: 'Undo',
        onPress: () => {
          restoreEntries(undo);
          setUpdateApplied(false);
          AsyncStorage.removeItem(appliedKey).catch(() => {});
        },
      },
    });
  };
  const showBanner = !hasPins && potentialPins.length > 0 && !bannerDismissed;
  const pinMap = useMemo(() => new Map(cataloguePins.map(pin => [pin.id, pin])), [cataloguePins]);
  useEffect(() => {
    const ids = items.map(i => i.pinhuntId).filter((x): x is string => !!x);
    if (ids.length) void ensurePins(ids);
  }, [items, ensurePins]);
  const currentChoices = useMemo(() => tradeItemChoices(items, isInitiator), [items, isInitiator]);
  const editChoices = useMemo(
    () => mergeChoices(currentChoices, matchPinChoices(potentialPins)),
    [currentChoices, potentialPins],
  );
  const editSelected = useMemo(() => new Set(currentChoices.map(choiceKey)), [currentChoices]);
  const saveItems = async (selected: Set<string>) => {
    if (!repo || !trade) return;
    if (await runAction(() => repo.setTradeItems(trade.id, toTradeItemInputs(editChoices, selected, isInitiator)))) {
      setEditPinsOpen(false);
    }
  };

  const handlePinPress = (pinhuntId: string) => {
    router.push({ pathname: '/pin/[id]', params: { id: pinhuntId } });
  };

  return (
    <>
      {/* No trade to name ("Trade not found."): just "Trade". */}
      <Stack.Screen options={{ title: error && !trade ? 'Trade' : trade?.counterpartyDeleted ? 'Trade with a deleted account' : otherUsername ? `Trade with @${otherUsername}` : 'Trade with the other collector' }} />
      <KeyboardAvoidingView
        style={{ flex: 1, backgroundColor: colors.homeBackground }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={90}
      >
        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.homeCoral} />
          </View>
        ) : error ? (
          <View style={styles.center}>
            <Text style={[styles.errorText, { color: colors.destructive }]}>{error}</Text>
            {/* Opened from a link there may be nothing to go back to. */}
            <Button variant="text" label="Go to Trades" onPress={() => (router.canGoBack() ? router.back() : router.replace('/my-trades'))} />
          </View>
        ) : !trade ? null : (
          <>
            {/* Status banner */}
            <View style={[styles.statusBar, { backgroundColor: statusColor(trade.status, colors) + '18', borderBottomColor: statusColor(trade.status, colors) + '33' }]}>
              <Text style={[styles.statusText, { color: statusColor(trade.status, colors) }]}>
                {tradeStatusLabel(trade.status)}
              </Text>
            </View>

            {/* The other collector deleted their account (#1160, migration 125). */}
            {trade.counterpartyDeleted ? (
              <View testID="trade-counterparty-deleted" style={[styles.noteBox, { backgroundColor: colors.homeAqua, borderBottomColor: colors.homeLine }]}>
                <Feather name="archive" size={12} color={colors.homeMuted} />
                <Text style={[styles.noteText, { color: colors.homeMuted }]}>
                  The other collector deleted their account. PinHunt keeps this record of the pins, dates and outcome for 12 months.
                </Text>
              </View>
            ) : null}

            {/* Trade note */}
            {trade.notes ? (
              <View style={[styles.noteBox, { backgroundColor: colors.homeAqua, borderBottomColor: colors.homeLine }]}>
                <Feather name="message-circle" size={12} color={colors.homeMuted} />
                <Text style={[styles.noteText, { color: colors.homeMuted }]}>Note from {otherUsername ? `@${otherUsername}` : 'the other collector'}: {trade.notes}</Text>
              </View>
            ) : null}

            {/* Potential match banner */}
            {showBanner && (
              <PotentialMatchBanner
                pins={potentialPins}
                colors={colors}
                onDismiss={dismissBanner}
                onPinPress={handlePinPress}
              />
            )}

            {/* Messages */}
            <ScrollView
              ref={scrollRef}
              testID="trade-scroll"
              style={styles.messageList}
              contentContainerStyle={{ padding: spacing.lg, gap: spacing.sm, paddingBottom: spacing.sm }}
              showsVerticalScrollIndicator={false}
              // Follow the chat to its latest message, except on a proposal: there the
              // pins you're deciding on come first, or a small screen opens below them.
              onContentSizeChange={() => { if (trade.status !== 'pending') scrollRef.current?.scrollToEnd({ animated: false }); }}
            >
              {(hasPins || canEditPins) && (
                <TradeItemsCard
                  items={items}
                  viewerIsInitiator={isInitiator}
                  pinFor={pinhuntId => pinMap.get(pinhuntId)}
                  onPinPress={handlePinPress}
                  onEdit={canEditPins ? () => setEditPinsOpen(true) : undefined}
                  agreed={trade.status !== 'pending'}
                />
              )}
              {hasPins && (
                <TradeValueComparison give={valueSides.give} get={valueSides.get} />
              )}
              {/* Timeline: what has happened so far */}
              {otherUsername && !(otherId && isBlocked(otherId)) ? (
                <Pressable
                  testID="trade-other-collector"
                  accessibilityRole="link"
                  accessibilityLabel={`View @${otherUsername}'s collector profile`}
                  onPress={() => router.push({ pathname: '/collector/[username]', params: { username: otherUsername } })}
                  style={[styles.identityRow, { borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}
                >
                  <Avatar name={otherUsername} size={32} />
                  <Text style={[styles.identityName, { color: colors.homeInk }]}>@{otherUsername}</Text>
                  <Feather name="chevron-right" size={16} color={colors.homeMuted} />
                </Pressable>
              ) : null}
              <View testID="trade-timeline" style={[styles.timeline, { borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}>
                <Text accessibilityRole="header" style={[styles.timelineTitle, { color: colors.homeInk }]}>Timeline</Text>
                {tradeTimeline(trade, userId, otherUsername ? `@${otherUsername}` : 'The other collector').map(step => (
                  <View key={step.key} style={styles.timelineRow} accessible accessibilityLabel={step.at ? `${step.label}, ${formatDate(step.at, 'medium', { market })}` : step.label}>
                    <View style={[styles.timelineDot, { backgroundColor: colors.homeCoral }]} />
                    <Text style={[styles.timelineText, { color: colors.homeInk }]}>{step.label}</Text>
                    {step.at ? <Text style={[styles.timelineTime, { color: colors.homeMuted }]}>{formatDate(step.at, 'medium', { market })}</Text> : null}
                  </View>
                ))}
              </View>

              {/* Messages now live in the chat. Earlier trade messages stay readable. */}
              {chatId && messages.length > 0 && (
                <Text accessibilityRole="header" style={[styles.earlierTitle, { color: colors.homeMuted }]}>Earlier messages</Text>
              )}
              {!chatId && chatId !== undefined && messages.length === 0 && canMessage && (
                <View style={styles.emptyMessages}>
                  <Text style={[styles.emptyMsgText, { color: colors.homeMuted }]}>
                    No messages yet. Start the conversation!
                  </Text>
                </View>
              )}
              {messages.map(msg => (
                <MessageBubble
                  key={msg.id}
                  msg={msg}
                  isMe={msg.senderId === userId}
                  colors={colors}
                />
              ))}

              {/* Rating prompt after completion */}
              {showRating && !trade.counterpartyDeleted && (
                <RatingPrompt
                  tradeId={trade.id}
                  onDone={() => setShowRating(false)}
                  onRated={() => setHasRated(true)}
                  colors={colors}
                  repo={repo}
                  userId={userId}
                />
              )}
                {trade.problemReason && (
                  <View style={[styles.reportBlock, { borderColor: colors.homeLine }]}>
                    <Text style={[styles.reportLabel, { color: colors.homeMuted }]}>Written by a collector</Text>
                    <Text style={[styles.problemNote, { color: colors.homeInk }]}>{trade.problemReason}</Text>
                  </View>
                )}
                {trade.problemResolutionNote && (
                  <Text style={[styles.resolutionNote, { color: colors.homeInk }]}>From PinHunt: {trade.problemResolutionNote}</Text>
                )}
            </ScrollView>

            {/* Action buttons */}
            {actioning ? (
              <View style={[styles.actionBar, { borderTopColor: colors.homeLine }]}>
                <ActivityIndicator color={colors.homeCoral} />
              </View>
            ) : (
              <View style={[styles.actionBar, { borderTopColor: colors.homeLine, backgroundColor: colors.homeBackground }]}>
                <ScrollView
                  style={{ maxHeight: Math.round(windowHeight * 0.4) }}
                  contentContainerStyle={styles.actionList}
                  keyboardShouldPersistTaps="handled"
                  nestedScrollEnabled
                >
                {actions?.nextStep && (
                  <Text style={[styles.nextStep, { color: colors.homeMuted }]}>{actions.nextStep}</Text>
                )}
                {theirTracking && (
                  <Text selectable style={[styles.nextStep, { color: colors.homeMuted }]}>Their tracking: {theirTracking}</Text>
                )}
                {yourTracking && (
                  <Text selectable style={[styles.nextStep, { color: colors.homeMuted }]}>Your tracking: {yourTracking}</Text>
                )}

                {/* Recipient: accept or decline a proposal */}
                {actions?.canAccept && (
                  <View style={styles.actionRow}>
                    <TouchableOpacity
                      onPress={() => setConfirmAction('decline')}
                      activeOpacity={0.85}
                      accessibilityRole="button"
                      style={[styles.actionBtn, { backgroundColor: colors.destructive + '18', borderColor: colors.destructive + '55' }]}
                    >
                      <Text style={[styles.actionBtnLabel, { color: colors.destructive }]}>Decline</Text>
                    </TouchableOpacity>
                    {/* Accept what's on screen: a change made meanwhile is refused. */}
                    <TouchableOpacity
                      onPress={() => hasPins
                        ? void runAction(() => repo!.acceptTrade(trade.id, trade.itemsVersion))
                        : setEditPinsOpen(true)}
                      activeOpacity={0.85}
                      accessibilityRole="button"
                      style={[styles.actionBtn, { backgroundColor: colors.owned + '18', borderColor: colors.owned + '55' }]}
                    >
                      <Text style={[styles.actionBtnLabel, { color: colors.owned }]}>{hasPins ? 'Accept' : 'Add Pins'}</Text>
                    </TouchableOpacity>
                  </View>
                )}

                {/* Each side: posted, with optional tracking */}
                {(actions?.canMarkPosted || actions?.canUpdateTracking) && (
                  <View style={styles.trackingRow}>
                    <TextInput
                      value={carrier}
                      onChangeText={setCarrier}
                      placeholder="Carrier (optional)"
                      placeholderTextColor={colors.homeMuted}
                      accessibilityLabel="Carrier"
                      maxLength={80}
                      style={[styles.trackingInput, { color: colors.homeInk, borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}
                    />
                    <TextInput
                      value={tracking}
                      onChangeText={setTracking}
                      placeholder="Tracking no. (optional)"
                      placeholderTextColor={colors.homeMuted}
                      accessibilityLabel="Tracking number"
                      autoCapitalize="characters"
                      autoCorrect={false}
                      maxLength={80}
                      style={[styles.trackingInput, { color: colors.homeInk, borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}
                    />
                  </View>
                )}
                {actions?.canMarkPosted && (
                  <TouchableOpacity
                    onPress={() => void markPosted()}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                    style={[styles.actionBtnFull, { backgroundColor: colors.homeCoral, borderColor: colors.homeCoral }]}
                  >
                    <Text style={[styles.actionBtnLabel, { color: colors.homeSurface }]}>I've Posted My Pins</Text>
                  </TouchableOpacity>
                )}
                {actions?.canUpdateTracking && (carrier.trim() !== '' || tracking.trim() !== '') && (
                  <TouchableOpacity
                    onPress={() => void markPosted()}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                    style={[styles.actionBtnFull, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}
                  >
                    <Text style={[styles.actionBtnLabel, { color: colors.homeInk }]}>Save Tracking</Text>
                  </TouchableOpacity>
                )}

                {/* Each side: received. The trade completes when both have. */}
                {actions?.canMarkReceived && (
                  <TouchableOpacity
                    onPress={() => setConfirmAction('received')}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                    style={[styles.actionBtnFull, { backgroundColor: colors.homeCoral, borderColor: colors.homeCoral }]}
                  >
                    <Text style={[styles.actionBtnLabel, { color: colors.homeSurface }]}>I've Received Their Pins</Text>
                  </TouchableOpacity>
                )}

                {actions?.canCancel && (
                  <TouchableOpacity
                    onPress={() => setConfirmAction('cancel')}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                    style={[styles.actionBtnFull, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}
                  >
                    <Text style={[styles.actionBtnLabel, { color: colors.homeMuted }]}>Cancel Trade</Text>
                  </TouchableOpacity>
                )}

                {actions?.canReportProblem && !reportOpen && (
                  <TouchableOpacity
                    onPress={() => setReportOpen(true)}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                    style={[styles.actionBtnFull, { backgroundColor: colors.destructive + '18', borderColor: colors.destructive + '55' }]}
                  >
                    <Text style={[styles.actionBtnLabel, { color: colors.destructive }]}>Report a Problem</Text>
                  </TouchableOpacity>
                )}
                {actions?.canReportProblem && reportOpen && (
                  <>
                    <TextInput
                      value={reportReason}
                      onChangeText={setReportReason}
                      placeholder="What went wrong? The other collector can read this."
                      placeholderTextColor={colors.homeMuted}
                      accessibilityLabel="What went wrong"
                      multiline
                      maxLength={500}
                      style={[styles.reportInput, { color: colors.homeInk, borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}
                    />
                    <View style={styles.actionRow}>
                      <TouchableOpacity
                        onPress={() => setReportOpen(false)}
                        activeOpacity={0.85}
                        accessibilityRole="button"
                        style={[styles.actionBtn, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}
                      >
                        <Text style={[styles.actionBtnLabel, { color: colors.homeMuted }]}>Back</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        onPress={() => void submitProblem()}
                        disabled={reportReason.trim() === ''}
                        activeOpacity={0.85}
                        accessibilityRole="button"
                        accessibilityState={{ disabled: reportReason.trim() === '' }}
                        style={[styles.actionBtn, { backgroundColor: colors.destructive + '18', borderColor: colors.destructive + '55', opacity: reportReason.trim() === '' ? 0.5 : 1 }]}
                      >
                        <Text style={[styles.actionBtnLabel, { color: colors.destructive }]}>Send Report</Text>
                      </TouchableOpacity>
                    </View>
                  </>
                )}

                {/* Collection update after completion (also offered once on its own) */}
                {completed && hasUpdateRows && updateApplied === false && (
                  <TouchableOpacity
                    onPress={() => setUpdateSheetOpen(true)}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                    style={[styles.actionBtnFull, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}
                  >
                    <Text style={[styles.actionBtnLabel, { color: colors.homeInk }]}>Update Your Collection</Text>
                  </TouchableOpacity>
                )}

                {/* Rate after completion (re-show prompt) */}
                {trade.status === 'completed' && !trade.counterpartyDeleted && !showRating && hasRated === false && (
                  <TouchableOpacity
                    onPress={() => setShowRating(true)}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                    style={[styles.actionBtnFull, { backgroundColor: colors.homeCoral, borderColor: colors.homeCoral }]}
                  >
                    <Text style={[styles.actionBtnLabel, { color: colors.homeSurface }]}>Rate this Trade</Text>
                  </TouchableOpacity>
                )}

                </ScrollView>

                {/* One conversation per trade: talk in the chat. A trade from
                    before chats were linked keeps its own message box. */}
                {chatId && (
                  <View style={[styles.inputRow, { borderTopColor: colors.homeLine }]}>
                    <TouchableOpacity
                      onPress={() => router.push(`/community/chat/${chatId}`)}
                      activeOpacity={0.85}
                      accessibilityRole="button"
                      accessibilityLabel="Message in chat"
                      style={[styles.actionBtnFull, styles.chatBtn, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}
                    >
                      <Feather name="message-circle" size={16} color={colors.homeInk} />
                      <Text style={[styles.actionBtnLabel, { color: colors.homeInk }]}>Message in chat</Text>
                    </TouchableOpacity>
                  </View>
                )}
                {chatId === null && canMessage && (
                  <View style={[styles.inputRow, { borderTopColor: colors.homeLine }]}>
                    <TextInput
                      value={msgText}
                      onChangeText={setMsgText}
                      placeholder="Type a message…"
                      placeholderTextColor={colors.homeMuted}
                      style={[styles.msgInput, { color: colors.homeInk, borderColor: colors.homeLine, backgroundColor: colors.homeAqua }]}
                      multiline
                      maxLength={1000}
                    />
                    <TouchableOpacity
                      onPress={sendMessage}
                      disabled={!msgText.trim() || sending}
                      activeOpacity={0.85}
                      accessibilityRole="button"
                      accessibilityLabel="Send"
                      accessibilityState={{ disabled: !msgText.trim() || sending, busy: sending }}
                      style={[styles.sendBtn, { backgroundColor: msgText.trim() ? colors.homeCoral : colors.homeAqua }]}
                    >
                      {sending
                        ? <ActivityIndicator color={colors.homeSurface} size="small" />
                        : <Feather name="send" size={16} color={msgText.trim() ? colors.homeSurface : colors.homeMuted} />
                      }
                    </TouchableOpacity>
                  </View>
                )}

                {/* Pad for device home indicator */}
                <View style={{ height: botPad }} />
              </View>
            )}
          </>
        )}
      </KeyboardAvoidingView>
      <TradePinsSheet
        visible={editPinsOpen}
        onClose={() => { if (!actioning) setEditPinsOpen(false); }}
        title={hasPins ? 'Change the pins' : 'Add the pins'}
        intro="The other collector sees your change in this trade. Pins can't change once it's accepted."
        confirmLabel="Save Pins"
        choices={editChoices}
        initialSelected={editSelected}
        busy={actioning}
        pinFor={pinhuntId => pinMap.get(pinhuntId)}
        onConfirm={selected => void saveItems(selected)}
      />
      <TradeCollectionUpdateSheet
        visible={updateSheetOpen}
        rows={updateRows}
        onClose={closeCollectionUpdate}
        onApply={applyCollectionUpdate}
      />
      <ConfirmDialog
        visible={confirmAction === 'received'}
        title="Received their pins?"
        message="The trade completes once you have both confirmed."
        confirmLabel="Yes, received"
        cancelLabel="No"
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => {
          setConfirmAction(null);
          if (repo && trade) void runAction(() => repo.markTradeReceived(trade.id));
        }}
      />
      <ConfirmDialog
        visible={confirmAction === 'decline'}
        title="Decline this trade?"
        message={`${otherUsername ? `@${otherUsername}` : 'The other collector'} will see it was declined.`}
        confirmLabel="Decline"
        cancelLabel="Keep"
        destructive
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => {
          setConfirmAction(null);
          if (repo && trade) void runAction(() => repo.declineTrade(trade.id));
        }}
      />
      <ConfirmDialog
        visible={confirmAction === 'cancel'}
        title="Cancel trade?"
        message="This cannot be undone."
        confirmLabel="Yes, cancel"
        cancelLabel="No"
        destructive
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => {
          setConfirmAction(null);
          if (repo && trade) void runAction(() => repo.cancelTrade(trade.id));
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  timeline:      { borderWidth: 1, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs + 2, marginBottom: spacing.sm },
  identityRow:   { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: spacing.md, marginBottom: spacing.sm },
  identityName:  { flex: 1, fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  timelineTitle: { fontSize: 14, fontFamily: 'Inter_600SemiBold', marginBottom: 2 },
  timelineRow:   { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 24 },
  timelineDot:   { width: 8, height: 8, borderRadius: 4 },
  timelineText:  { flex: 1, fontSize: 13, fontFamily: 'Inter_400Regular' },
  timelineTime:  { fontSize: 12, fontFamily: 'Inter_400Regular' },
  earlierTitle:  { fontSize: 11, fontFamily: 'Inter_500Medium', textTransform: 'uppercase', letterSpacing: 0.4, marginTop: spacing.sm },
  chatBtn:       { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  errorText: { fontSize: 14, fontFamily: 'Inter_400Regular' },
  statusBar: { padding: spacing.md, borderBottomWidth: 1, alignItems: 'center' },
  statusText: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  noteBox: { flexDirection: 'row', gap: spacing.sm, padding: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth },
  noteText: { flex: 1, fontSize: 12, fontFamily: 'Inter_400Regular' },
  messageList: { flex: 1 },
  emptyMessages: { alignItems: 'center', paddingVertical: spacing.xxxl + spacing.sm },
  emptyMsgText: { fontSize: 14, fontFamily: 'Inter_400Regular' },
  bubbleRow: { flexDirection: 'row' },
  bubbleRowMe: { justifyContent: 'flex-end' },
  bubble: { maxWidth: '78%', padding: spacing.sm + 2, borderRadius: radius.lg, borderWidth: 1, gap: 3 },
  bubbleMe: { borderRadius: radius.lg, borderWidth: 0 },
  bubbleText: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 19 },
  bubbleTime: { fontSize: 10, fontFamily: 'Inter_400Regular', textAlign: 'right' },
  actionBar: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: spacing.md, paddingTop: spacing.sm + 2, gap: spacing.sm + 2 },
  actionRow: { flexDirection: 'row', gap: spacing.sm + 2 },
  actionList: { gap: spacing.sm + 2 },
  trackingRow: { gap: spacing.sm },
  trackingInput: { paddingHorizontal: spacing.md + 2, paddingVertical: spacing.sm + 2, fontSize: 14, fontFamily: 'Inter_400Regular', borderWidth: 1, borderRadius: radius.sm },
  resolutionNote: { fontSize: 13, fontFamily: 'Inter_600SemiBold', paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  reportBlock: { marginHorizontal: spacing.md, marginVertical: spacing.xs, padding: spacing.sm, borderWidth: 1, borderRadius: radius.sm, gap: 2 },
  reportLabel: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  problemNote: { fontSize: 13, fontFamily: 'Inter_500Medium' },
  reportInput: { minHeight: 72, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, fontSize: 14, fontFamily: 'Inter_400Regular', borderWidth: 1, borderRadius: radius.sm, textAlignVertical: 'top' },
  nextStep: { fontSize: 13, fontFamily: 'Inter_500Medium', textAlign: 'center' },
  actionBtn: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: spacing.md - 1, borderWidth: 1, borderRadius: radius.sm },
  actionBtnFull: { alignItems: 'center', paddingVertical: spacing.md - 1, borderWidth: 1, borderRadius: radius.sm },
  actionBtnLabel: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm, paddingTop: spacing.sm + 2, borderTopWidth: StyleSheet.hairlineWidth },
  msgInput: { flex: 1, paddingHorizontal: spacing.md + 2, paddingVertical: spacing.sm + 2, fontSize: 14, fontFamily: 'Inter_400Regular', maxHeight: 120, borderWidth: 1, borderRadius: 22 },
  sendBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 22 },
  // Rating
  ratingBox: { padding: spacing.lg, borderWidth: 1, borderRadius: radius.md, gap: spacing.md, marginTop: spacing.sm },
  ratingTitle: { fontSize: 16, fontFamily: 'Inter_700Bold' },
  ratingSub: { fontSize: 13, fontFamily: 'Inter_400Regular' },
  ratingInput: { borderWidth: 1, borderRadius: radius.sm, padding: spacing.sm + 2, fontSize: 14, fontFamily: 'Inter_400Regular', minHeight: 60, textAlignVertical: 'top' },
  ratingBtns: { flexDirection: 'row', gap: spacing.md },
  ratingBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, paddingVertical: spacing.md, borderWidth: 1, borderRadius: radius.sm },
  ratingBtnLabel: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  skipLabel: { textAlign: 'center', fontSize: 13, fontFamily: 'Inter_400Regular' },
});
