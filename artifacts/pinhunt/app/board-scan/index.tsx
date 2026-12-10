/**
 * Scan a board (#924): a collector photographs a whole board of pins. The
 * photo goes to POST /scan/board (#923); the results screen
 * (board-scan/[id]) follows the matching and adds the pins.
 *
 * Behind the 'collector_board_scan' feature flag (migration 113), and the
 * server's own BOARD_SCAN_COLLECTOR_ENABLED. Nothing is sent until the
 * collector has confirmed the photo is theirs (three ticks, as the server
 * requires) and allowed AI photo processing (useAiPhotoConsent).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { Feather } from '@expo/vector-icons';
import { useAuth } from '@/context/AuthContext';
import { useFeature } from '@/hooks/useFeature';
import { useAiPhotoConsent } from '@/hooks/useAiPhotoConsent';
import { useColors } from '@/hooks/useColors';
import { FeatureOffRedirect } from '@/components/FeatureOffRedirect';
import { ScreenContainer } from '@/components/ui/ScreenContainer';
import { Button } from '@/components/ui/Button';
import { BoardFailureView } from '@/components/boardScan/BoardScanViews';
import { radius, spacing } from '@/constants/theme';
import { prepareScanPhoto } from '@/utils/scanPhoto';
import { BOARD_MAX_EDGE, boardFailure, startBoardScan, type BoardFailure } from '@/utils/boardScan';
import { loadRecentBoards, rememberBoard, type RecentBoard } from '@/lib/recentBoardScans';

type Picked = { uri: string; width?: number; height?: number };

const TICKS = [
  { key: 'ownPhoto', label: 'I took this photo of my own board.' },
  { key: 'processing', label: 'PinHunt can process it to find and match the pins.' },
  { key: 'notThirdPartyCatalogue', label: "It isn't taken from Pin & Pop or another catalogue or website." },
] as const;
type TickKey = (typeof TICKS)[number]['key'];

function formatDay(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export default function ScanBoardScreen() {
  const colors = useColors();
  const router = useRouter();
  const { session } = useAuth();
  const userId = session?.user?.id;
  const token = session?.access_token;
  const feature = useFeature('collector_board_scan');
  const consent = useAiPhotoConsent();

  const [ticks, setTicks] = useState<Record<TickKey, boolean>>({ ownPhoto: false, processing: false, notThirdPartyCatalogue: false });
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<BoardFailure | null>(null);
  const [lastPhoto, setLastPhoto] = useState<Picked | null>(null);
  const [recent, setRecent] = useState<RecentBoard[]>([]);
  const allTicked = TICKS.every((t) => ticks[t.key]);

  useFocusEffect(useCallback(() => {
    let live = true;
    loadRecentBoards(userId).then((list) => { if (live) setRecent(list); });
    return () => { live = false; };
  }, [userId]));

  const send = useCallback(async (photo: Picked) => {
    if (!token) return;
    setFailure(null);
    setLastPhoto(photo);
    if (!(await consent.ensure())) return;
    setSending(true);
    try {
      const prepared = await prepareScanPhoto(photo.uri, photo.width, photo.height, BOARD_MAX_EDGE);
      const { board } = await startBoardScan(prepared.base64, token, { ownPhoto: true, processing: true, notThirdPartyCatalogue: true });
      await rememberBoard(userId, { id: board.id, createdAt: board.createdAt });
      router.replace({ pathname: '/board-scan/[id]', params: { id: board.id } });
    } catch (err) {
      setFailure(boardFailure(err));
    } finally {
      setSending(false);
    }
  }, [token, userId, consent, router]);

  const pick = useCallback(async (from: 'camera' | 'library') => {
    if (from === 'camera' && Platform.OS !== 'web') {
      const { status } = await ImagePicker.requestCameraPermissionsAsync();
      if (status !== 'granted') {
        setFailure({ kind: 'photo', title: 'Camera access needed', message: 'Allow camera access in Settings, or choose a photo of your board instead.', retry: false });
        return;
      }
    }
    const launch = from === 'camera' ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
    // Full quality: prepareScanPhoto does the one re-encode, at board size.
    const result = await launch({ mediaTypes: 'images', quality: 1 });
    if (result.canceled || !result.assets?.[0]) return;
    const a = result.assets[0];
    await send({ uri: a.uri, width: a.width, height: a.height });
  }, [send]);

  if (!feature.loading && !feature.enabled) return <FeatureOffRedirect />;

  if (failure && !sending) {
    return (
      <ScreenContainer edges={{ top: false }}>
        <BoardFailureView
          failure={failure}
          onRetry={lastPhoto ? () => send(lastPhoto) : undefined}
          secondary={failure.kind === 'limit' || failure.kind === 'busy' || failure.kind === 'off'
            ? { label: 'Scan a single pin', icon: 'camera', onPress: () => router.replace('/(tabs)/scan') }
            : { label: 'Choose another photo', icon: 'image', onPress: () => { setFailure(null); void pick('library'); } }}
        />
      </ScreenContainer>
    );
  }

  return (
    <ScreenContainer edges={{ top: false }}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.homeInk }]}>Scan a whole board</Text>
        <Text style={[styles.body, { color: colors.homeMuted }]}>
          Photograph a board, lanyard or binder page and we&apos;ll find each pin on it. You choose which ones to add to your collection.
        </Text>
        <View style={[styles.tips, { backgroundColor: colors.homeAqua }]}>
          {['Straight on, in good light, with the whole board in the frame.', 'Up to 60 pins on one board.', 'Boards are deleted after 30 days, unless you send a pin’s photo in.'].map((t) => (
            <View key={t} style={styles.tipRow}>
              <Feather name="check" size={14} color={colors.homeInk} />
              <Text style={[styles.body, styles.flex, { color: colors.homeInk }]}>{t}</Text>
            </View>
          ))}
        </View>

        <Text style={[styles.label, { color: colors.homeInk }]}>About your photo</Text>
        {TICKS.map((t) => (
          <TouchableOpacity
            key={t.key}
            style={styles.tickRow}
            activeOpacity={0.8}
            onPress={() => setTicks((s) => ({ ...s, [t.key]: !s[t.key] }))}
            accessibilityRole="switch"
            accessibilityState={{ checked: ticks[t.key] }}
            accessibilityLabel={t.label}
          >
            <Switch value={ticks[t.key]} onValueChange={(v) => setTicks((s) => ({ ...s, [t.key]: v }))} />
            <Text style={[styles.body, styles.flex, { color: colors.homeInk }]}>{t.label}</Text>
          </TouchableOpacity>
        ))}

        <View style={styles.actions}>
          <Button label={sending ? 'Sending your board…' : 'Take a photo'} icon="camera" disabled={!allTicked || sending || !token} onPress={() => pick('camera')} />
          <Button label="Choose a photo" icon="image" variant="secondary" disabled={!allTicked || sending || !token} onPress={() => pick('library')} />
          {!allTicked && <Text style={[styles.small, { color: colors.homeMuted }]}>Tick all three to scan a board.</Text>}
        </View>

        {recent.length > 0 && (
          <View style={styles.recent}>
            <Text accessibilityRole="header" style={[styles.label, { color: colors.homeInk }]}>Your boards</Text>
            {recent.map((b) => (
              <TouchableOpacity
                key={b.id}
                style={[styles.recentRow, { borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}
                onPress={() => router.push({ pathname: '/board-scan/[id]', params: { id: b.id } })}
                accessibilityRole="button"
                accessibilityLabel={`Board scanned ${formatDay(b.createdAt)}`}
              >
                <Feather name="grid" size={18} color={colors.homeInk} />
                <Text style={[styles.body, styles.flex, { color: colors.homeInk }]}>Board scanned {formatDay(b.createdAt)}</Text>
                <Feather name="chevron-right" size={18} color={colors.homeMuted} />
              </TouchableOpacity>
            ))}
          </View>
        )}
      </ScrollView>
      {consent.sheet}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scroll: { padding: spacing.lg, gap: spacing.md },
  title: { fontSize: 22, fontFamily: 'Inter_700Bold' },
  body: { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular' },
  small: { fontSize: 12.5, fontFamily: 'Inter_400Regular', textAlign: 'center' },
  label: { fontSize: 15, fontFamily: 'Inter_700Bold', marginTop: spacing.sm },
  tips: { borderRadius: radius.md, padding: spacing.md, gap: spacing.xs },
  tipRow: { flexDirection: 'row', gap: spacing.sm, alignItems: 'flex-start' },
  tickRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  actions: { gap: spacing.sm, marginTop: spacing.sm },
  recent: { gap: spacing.sm, marginTop: spacing.md },
  recentRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderWidth: 1, borderRadius: radius.md, padding: spacing.md },
});
