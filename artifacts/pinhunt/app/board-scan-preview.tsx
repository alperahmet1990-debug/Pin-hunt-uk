/**
 * Board scan mock-ups (LW-B02, #922). Static, demo mode only: nothing here is
 * wired to the scan API, the camera or the collection. `?state=` picks the
 * screen: results (default) | progress | error | limit.
 */
import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useLocalSearchParams } from 'expo-router';
import { isDemoMode } from '@/lib/demoMode';
import { FeatureOffRedirect } from '@/components/FeatureOffRedirect';
import { ScreenContainer } from '@/components/ui/ScreenContainer';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { ErrorState } from '@/components/ui/ErrorState';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { useColors } from '@/hooks/useColors';
import { radius, spacing } from '@/constants/theme';

type PreviewState = 'results' | 'progress' | 'error' | 'limit';
type AddStatus = 'owned' | 'for_trade' | 'wanted';

interface MockPin { id: string; name: string; set: string }
const HAS_PHOTO: MockPin[] = [
  { id: 'a', name: 'Cinderella Castle Fireworks', set: 'Castle Series' },
  { id: 'b', name: 'Stitch Pirate', set: 'Stitch Crashes' },
  { id: 'c', name: 'Minnie Bow Mystery', set: 'Bow Collection' },
  { id: 'd', name: 'Figaro Cheeky', set: 'Cheeky Cats' },
];
const NEEDS_PHOTO: MockPin[] = [
  { id: 'e', name: 'Haunted Mansion Hitchhiker', set: 'Halloween Paris' },
  { id: 'f', name: 'Donald Duck Parade', set: 'Parade Series' },
];
const NOT_SURE: { id: string; options: string[] } = {
  id: 'g', options: ['Mickey Balloon Cluster', 'Mickey Balloon Red', 'Mickey Party Hat'],
};

const STATUS_OPTIONS = [
  { value: 'owned' as const, label: 'Owned', icon: 'check-circle' as const, tone: 'owned' as const },
  { value: 'for_trade' as const, label: 'For Trade', icon: 'repeat' as const, tone: 'forTrade' as const },
  { value: 'wanted' as const, label: 'ISO', icon: 'bookmark' as const, tone: 'wanted' as const },
];

function Placeholder({ size, icon, label }: { size: number; icon: React.ComponentProps<typeof Feather>['name']; label?: string }) {
  const colors = useColors();
  return (
    <View
      accessible={!!label}
      accessibilityLabel={label}
      style={{ width: size, height: size, borderRadius: radius.md, backgroundColor: colors.homeAqua, alignItems: 'center', justifyContent: 'center' }}
    >
      <Feather name={icon} size={Math.round(size / 3)} color={colors.homeMuted} />
    </View>
  );
}

function GroupHeader({ title, count, hint }: { title: string; count: number; hint: string }) {
  const colors = useColors();
  return (
    <View style={styles.groupHead}>
      <Text accessibilityRole="header" style={[styles.groupTitle, { color: colors.homeInk }]}>{title} ({count})</Text>
      <Text style={[styles.hint, { color: colors.homeMuted }]}>{hint}</Text>
    </View>
  );
}

function Tick({ on }: { on: boolean }) {
  const colors = useColors();
  return (
    <View style={[styles.tick, { borderColor: on ? colors.homeCoral : colors.homeLine, backgroundColor: on ? colors.homeCoral : colors.homeSurface }]}>
      {on && <Feather name="check" size={14} color={colors.homeSurface} />}
    </View>
  );
}

function Results() {
  const colors = useColors();
  const [selected, setSelected] = useState<string[]>(['a', 'b', 'c', 'd']);
  const [status, setStatus] = useState<AddStatus>('owned');
  const [sent, setSent] = useState<string[]>([]);
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const n = selected.length;
  // On short screens (320 x 568) the bar drops its label and tightens up, so
  // more of the results show above it. It pads for the home indicator itself.
  const compact = useWindowDimensions().height < 700;
  const insets = useSafeAreaInsets();

  return (
    <View style={styles.flex}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.homeInk }]}>We found 7 pins on your board</Text>
        <Text style={[styles.hint, { color: colors.homeMuted }]}>Tick the ones to add. Nothing is saved until you add them.</Text>

        <GroupHeader title="Matched" count={HAS_PHOTO.length} hint="Catalogue photo ready" />
        <View style={styles.grid}>
          {HAS_PHOTO.map((p) => {
            const on = selected.includes(p.id);
            return (
              <TouchableOpacity
                key={p.id}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                accessibilityLabel={`${p.name}, ${p.set}`}
                onPress={() => toggle(p.id)}
                style={[styles.tile, { backgroundColor: colors.homeSurface, borderColor: on ? colors.homeCoral : colors.homeLine }]}
              >
                <Placeholder size={72} icon="image" />
                <View style={styles.tick2}><Tick on={on} /></View>
                <Text numberOfLines={2} style={[styles.pinName, { color: colors.homeInk }]}>{p.name}</Text>
                <Text numberOfLines={1} style={[styles.setName, { color: colors.homeMuted }]}>{p.set}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <GroupHeader title="Matched, needs a photo" count={NEEDS_PHOTO.length} hint="We have no catalogue photo yet. Your crop can help." />
        {NEEDS_PHOTO.map((p) => {
          const done = sent.includes(p.id);
          return (
            <View key={p.id} style={[styles.row, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
              <Placeholder size={64} icon="crop" label="Crop from your board" />
              <View style={styles.flex}>
                <Text numberOfLines={2} style={[styles.pinName, { color: colors.homeInk }]}>{p.name}</Text>
                <Text numberOfLines={1} style={[styles.setName, { color: colors.homeMuted }]}>{p.set}</Text>
                <View style={styles.rowAction}>
                  {done ? (
                    <Chip label="Sent for review" icon="check" tone="owned" />
                  ) : (
                    <Button label="Send this photo" icon="send" size="compact" variant="secondary" onPress={() => setSent((s) => [...s, p.id])} />
                  )}
                </View>
              </View>
            </View>
          );
        })}

        <GroupHeader title="Not sure" count={1} hint="Pick the closest, or tell us it's missing." />
        <View style={[styles.row, styles.col, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
          <View style={styles.rowTop}>
            <Placeholder size={64} icon="crop" label="Crop from your board" />
            <Text style={[styles.hint, styles.flex, { color: colors.homeMuted }]}>Top 3 guesses for this pin</Text>
          </View>
          {NOT_SURE.options.map((o) => (
            <Button key={o} label={o} variant="secondary" size="compact" align="start" trailingIcon="chevron-right" onPress={() => {}} />
          ))}
          <Button label="None of these" variant="text" icon="plus-circle" onPress={() => {}} accessibilityLabel="None of these, suggest a missing pin" />
        </View>
      </ScrollView>

      <View
        accessibilityLabel="Add selected pins as"
        style={[styles.bar, compact && styles.barCompact, { paddingBottom: (compact ? spacing.md : spacing.lg) + insets.bottom, backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
      >
        {!compact && <Text style={[styles.barLabel, { color: colors.homeMuted }]}>Add selected pins as</Text>}
        <SegmentedControl options={STATUS_OPTIONS} value={status} onChange={setStatus} />
        <Button label={n === 0 ? 'Tick pins to add' : `Add ${n} to collection`} icon="plus" disabled={n === 0} onPress={() => {}} />
      </View>
    </View>
  );
}

function Progress() {
  const colors = useColors();
  return (
    <View style={[styles.center, styles.scroll]}>
      <Placeholder size={160} icon="grid" label="Your board photo" />
      <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={[styles.title, styles.centerText, { color: colors.homeInk }]}>Looking at your board…</Text>
      <Text style={[styles.hint, styles.centerText, { color: colors.homeMuted }]}>Found 5 pins so far. A full board can take about a minute.</Text>
      <View style={[styles.track, { backgroundColor: colors.homeLine }]} accessibilityRole="progressbar" accessibilityLabel="5 of about 12 pins checked">
        <View style={[styles.fill, { width: '42%', backgroundColor: colors.homeCoral }]} />
      </View>
      <Button label="Cancel" variant="text" onPress={() => {}} />
    </View>
  );
}

function Failure({ limit }: { limit: boolean }) {
  return (
    <View style={styles.scroll}>
      {limit ? (
        <ErrorState
          error={{ kind: 'limit', title: "You've used today's board scans", message: 'Board scans reset tomorrow. You can still scan one pin at a time, or add pins from the catalogue.', retry: false }}
          secondary={{ label: 'Scan a single pin', icon: 'camera', onPress: () => {} }}
        />
      ) : (
        <ErrorState
          error={{ kind: 'unreachable', title: "Couldn't read your board", message: 'Something went wrong on our side. Your photo is still here, so you can try again.' }}
          onRetry={() => {}}
          secondary={{ label: 'Choose another photo', icon: 'image', onPress: () => {} }}
        />
      )}
    </View>
  );
}

export default function BoardScanPreview() {
  const { state } = useLocalSearchParams<{ state?: string }>();
  if (!isDemoMode) return <FeatureOffRedirect />;
  const s = (['results', 'progress', 'error', 'limit'] as PreviewState[]).includes(state as PreviewState) ? (state as PreviewState) : 'results';
  // The stack header already covers the top safe area. On results the sticky
  // bar pads for the bottom itself, so nothing sits below it.
  return (
    <ScreenContainer edges={{ top: false, bottom: s !== 'results' }}>
      {s === 'results' && <Results />}
      {s === 'progress' && <Progress />}
      {(s === 'error' || s === 'limit') && <Failure limit={s === 'limit'} />}
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  scroll: { padding: spacing.lg, gap: spacing.md },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.lg },
  centerText: { textAlign: 'center' },
  title: { fontSize: 22, fontFamily: 'Inter_700Bold' },
  hint: { fontSize: 13.5, lineHeight: 19, fontFamily: 'Inter_400Regular' },
  groupHead: { marginTop: spacing.md, gap: 2 },
  groupTitle: { fontSize: 16, fontFamily: 'Inter_700Bold' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  tile: { width: '47.5%', flexGrow: 1, borderWidth: 1.5, borderRadius: radius.lg, padding: spacing.md, gap: 2, minWidth: 130 },
  tick2: { position: 'absolute', top: spacing.sm, right: spacing.sm },
  tick: { width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  pinName: { fontSize: 14, fontFamily: 'Inter_600SemiBold', marginTop: spacing.xs },
  setName: { fontSize: 12.5, fontFamily: 'Inter_400Regular' },
  row: { flexDirection: 'row', gap: spacing.md, borderWidth: 1, borderRadius: radius.lg, padding: spacing.md },
  col: { flexDirection: 'column' },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  rowAction: { marginTop: spacing.sm, alignItems: 'flex-start' },
  bar: { borderTopWidth: 1, padding: spacing.lg, gap: spacing.sm },
  barCompact: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.sm },
  barLabel: { fontSize: 12.5, fontFamily: 'Inter_600SemiBold' },
  track: { height: 8, borderRadius: 4, alignSelf: 'stretch', overflow: 'hidden' },
  fill: { height: 8, borderRadius: 4 },
});
