/**
 * Approve confident matches as a batch (#928). A grid of up to 12 seller or
 * board photos the matcher is confident about: their photo over our pin.
 * Tap a tile to leave it out (it stays in the queue for one-by-one review),
 * then "Approve N". The server checks each one again before approving.
 */
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { useAuth } from '@/context/AuthContext';
import { radius, spacing } from '@/constants/theme';
import { approveBatch, BATCH_LANES, fetchConfident, type BatchResult, type LaneKey, type ReviewItem } from '@/lib/adminReview';

export default function ReviewBatchScreen() {
  const colors = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { lane: rawLane } = useLocalSearchParams<{ lane?: string }>();
  const lane = (BATCH_LANES as readonly string[]).includes(rawLane ?? '') ? (rawLane as LaneKey) : null;
  const { session } = useAuth();
  const token = session?.access_token ?? null;

  const [items, setItems] = useState<ReviewItem[] | null>(null);
  const [left, setLeft] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BatchResult | null>(null);

  useEffect(() => {
    if (!token || !lane) return;
    let cancelled = false;
    fetchConfident(token, lane)
      .then((r) => { if (!cancelled) setItems(r.items); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load confident matches.'); });
    return () => { cancelled = true; };
  }, [token, lane]);

  const kept = (items ?? []).filter((i) => !left.has(i.id));
  const toggle = (id: string) => {
    if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
    setLeft((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  };

  const approve = async () => {
    if (!token || !kept.length) return;
    setBusy(true);
    try {
      const r = await approveBatch(token, kept);
      if (Platform.OS !== 'web') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      setResult(r);
    } finally {
      setBusy(false);
    }
  };

  const backToReview = () => router.replace({ pathname: '/admin/review-run', params: lane ? { lane } : {} } as never);
  const botPad = Platform.OS === 'web' ? 16 : insets.bottom + 12;
  const what = lane === 'board_photos' ? 'board photos' : 'seller photos';

  return (
    <>
      <Stack.Screen options={{ title: 'Approve as a batch' }} />
      <View style={{ flex: 1, backgroundColor: colors.homeBackground }}>
        {!lane ? (
          <Text style={[styles.note, { color: colors.homeMuted, padding: spacing.lg }]}>Batch approval is for seller and board photos.</Text>
        ) : error ? (
          <View style={[styles.notice, { backgroundColor: colors.destructive + '12', borderColor: colors.destructive + '30' }]}>
            <Feather name="alert-circle" size={14} color={colors.destructive} />
            <Text style={[styles.noticeText, { color: colors.destructive }]}>{error}</Text>
          </View>
        ) : !items ? (
          <View style={styles.center}><ActivityIndicator color={colors.homeCoral} /></View>
        ) : result ? (
          <View style={styles.center} testID="batch-result">
            <Feather name="check-circle" size={28} color={colors.owned} />
            <Text style={[styles.resultTitle, { color: colors.homeInk }]}>
              {result.approved} approved{result.left ? ` · ${result.left} left for one-by-one review` : ''}
            </Text>
            {result.problems.slice(0, 3).map((p) => (
              <Text key={p} style={[styles.note, { color: colors.homeMuted, textAlign: 'center' }]}>{p}</Text>
            ))}
            <TouchableOpacity testID="back-to-review" onPress={backToReview} style={[styles.approve, { backgroundColor: colors.homeCoral, alignSelf: 'stretch' }]}>
              <Text style={[styles.approveLabel, { color: colors.homeSurface }]}>Back to review</Text>
            </TouchableOpacity>
          </View>
        ) : !items.length ? (
          <View style={styles.center}>
            <Text style={[styles.resultTitle, { color: colors.homeInk }]}>No confident {what} right now.</Text>
            <Text style={[styles.note, { color: colors.homeMuted, textAlign: 'center' }]}>Review them one by one instead.</Text>
            <TouchableOpacity onPress={backToReview} style={[styles.approve, { backgroundColor: colors.homeCoral, alignSelf: 'stretch' }]}>
              <Text style={[styles.approveLabel, { color: colors.homeSurface }]}>Back to review</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}>
              <Text style={[styles.note, { color: colors.homeMuted }]}>
                {items.length} confident {what}. Tap any that look wrong to leave them out; they stay in the queue.
              </Text>
              <View style={styles.grid}>
                {items.map((item) => {
                  const out = left.has(item.id);
                  return (
                    <Pressable
                      key={item.id}
                      testID={`tile-${item.id}`}
                      onPress={() => toggle(item.id)}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: !out }}
                      accessibilityLabel={`${item.title}, ${item.confidence !== null ? `${Math.round(item.confidence * 100)}%` : ''}${out ? ', left out' : ''}`}
                      style={[styles.tile, { backgroundColor: colors.homeSurface, borderColor: out ? colors.homeLine : colors.owned, opacity: out ? 0.45 : 1 }]}
                    >
                      <View style={[styles.img, { backgroundColor: colors.homeAqua }]}>
                        {item.theirImageUrl ? <Image source={{ uri: item.theirImageUrl }} style={StyleSheet.absoluteFill} resizeMode="contain" /> : <Feather name="image" size={18} color={colors.homeMuted} />}
                      </View>
                      <View style={[styles.img, { backgroundColor: colors.homeAqua }]}>
                        {item.pin?.imageUrl ? <Image source={{ uri: item.pin.imageUrl }} style={StyleSheet.absoluteFill} resizeMode="contain" /> : <Text style={[styles.pinId, { color: colors.homeMuted }]}>{item.pin?.pinhuntId ?? ''}</Text>}
                      </View>
                      <Text style={[styles.tileTitle, { color: colors.homeInk }]} numberOfLines={2}>{item.title}</Text>
                      <Text style={[styles.pinId, { color: colors.homeMuted }]}>{item.confidence !== null ? `${Math.round(item.confidence * 100)}%` : ''}</Text>
                      <View style={[styles.badge, { backgroundColor: out ? colors.homeLine : colors.owned }]}>
                        <Feather name={out ? 'x' : 'check'} size={12} color="#FFFFFF" />
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </ScrollView>
            <View style={[styles.bar, { paddingBottom: botPad, borderTopColor: colors.homeLine }]}>
              <TouchableOpacity
                testID="approve-all"
                onPress={approve}
                disabled={busy || !kept.length}
                accessibilityRole="button"
                style={[styles.approve, { backgroundColor: colors.owned, opacity: busy || !kept.length ? 0.5 : 1 }]}
              >
                {busy ? <ActivityIndicator color="#FFFFFF" /> : (
                  <Text style={[styles.approveLabel, { color: '#FFFFFF' }]}>
                    {kept.length ? `Approve ${kept.length}` : 'Nothing selected'}
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </>
        )}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  center:      { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.xl },
  notice:      { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, margin: spacing.lg, padding: spacing.md, borderWidth: 1, borderRadius: radius.md },
  noticeText:  { flex: 1, fontSize: 13, fontFamily: 'Inter_400Regular' },
  note:        { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 19 },
  resultTitle: { fontSize: 17, fontFamily: 'Inter_600SemiBold', textAlign: 'center' },
  grid:        { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  tile:        { width: '31%', borderWidth: 2, borderRadius: radius.md, padding: 4, gap: 3 },
  img:         { aspectRatio: 1, borderRadius: radius.sm, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  tileTitle:   { fontSize: 11, fontFamily: 'Inter_600SemiBold' },
  pinId:       { fontSize: 10, fontFamily: 'Inter_400Regular' },
  badge:       { position: 'absolute', top: 6, right: 6, width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  bar:         { paddingHorizontal: spacing.lg, paddingTop: spacing.md, borderTopWidth: StyleSheet.hairlineWidth },
  approve:     { minHeight: 56, borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center' },
  approveLabel:{ fontSize: 16, fontFamily: 'Inter_600SemiBold' },
});
