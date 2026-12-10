/**
 * Board scan screens (#922 mock-ups, wired in #924): the results in three
 * groups, the progress while a board is processed, and the failure states.
 * Presentational only: the live screen (app/board-scan/[id].tsx) and the
 * demo preview (app/board-scan-preview.tsx) both pass their data in.
 */
import React from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { ErrorState } from '@/components/ui/ErrorState';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { useColors } from '@/hooks/useColors';
import { radius, spacing } from '@/constants/theme';
import type { BoardAddStatus, BoardFailure } from '@/utils/boardScan';
import type { UserErrorKind } from '@/utils/userError';

export const STATUS_OPTIONS = [
  { value: 'owned' as const, label: 'Owned', icon: 'check-circle' as const, tone: 'owned' as const },
  { value: 'for_trade' as const, label: 'For Trade', icon: 'repeat' as const, tone: 'forTrade' as const },
  { value: 'wanted' as const, label: 'ISO', icon: 'bookmark' as const, tone: 'wanted' as const },
];

export interface ResultPin {
  /** The board pin's id. */
  key: string;
  name: string;
  set: string | null;
  /** Catalogue photo (Matched) or the crop from the board (the other groups). */
  imageUrl: string | null;
  selected: boolean;
  /** Already in the collection, e.g. "Owned". */
  inCollection?: string | null;
}

export interface NeedsPhotoPin extends ResultPin {
  sent: boolean;
  sending: boolean;
}

export interface NotSureResult {
  key: string;
  cropUrl: string | null;
  guesses: { pinId: string; label: string }[];
}

function Thumb({ size, uri, icon, label }: { size: number; uri: string | null; icon: React.ComponentProps<typeof Feather>['name']; label?: string }) {
  const colors = useColors();
  const box = { width: size, height: size, borderRadius: radius.md, backgroundColor: colors.homeAqua };
  if (uri) {
    return <Image source={{ uri }} style={box} contentFit="contain" accessible={!!label} accessibilityLabel={label} />;
  }
  return (
    <View accessible={!!label} accessibilityLabel={label} style={[box, styles.center]}>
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

function Notice({ text }: { text: string }) {
  const colors = useColors();
  return (
    <View style={[styles.notice, { backgroundColor: colors.homeAqua }]}>
      <Feather name="info" size={16} color={colors.homeInk} />
      <Text style={[styles.hint, styles.flex, { color: colors.homeInk }]}>{text}</Text>
    </View>
  );
}

export interface BoardResultsProps {
  matched: ResultPin[];
  needsPhoto: NeedsPhotoPin[];
  notSure: NotSureResult[];
  /** Notes above the groups, e.g. the pin or cost limit was reached. */
  notices?: string[];
  status: BoardAddStatus;
  onStatus: (s: BoardAddStatus) => void;
  onToggle: (key: string) => void;
  onSend: (key: string) => void;
  onPick: (key: string, pinId: string) => void;
  onNone: (key: string) => void;
  onAdd: () => void;
  adding?: boolean;
}

export function BoardResults({
  matched, needsPhoto, notSure, notices = [], status, onStatus, onToggle, onSend, onPick, onNone, onAdd, adding,
}: BoardResultsProps) {
  const colors = useColors();
  const total = matched.length + needsPhoto.length + notSure.length;
  const n = matched.filter((p) => p.selected).length + needsPhoto.filter((p) => p.selected).length;
  // On short screens (320 x 568) the bar drops its label and tightens up, so
  // more of the results show above it. It pads for the home indicator itself.
  const compact = useWindowDimensions().height < 700;
  const insets = useSafeAreaInsets();

  return (
    <View style={styles.flex}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.homeInk }]}>
          {total === 0 ? "We couldn't find pins on your board" : `We found ${total} pin${total === 1 ? '' : 's'} on your board`}
        </Text>
        <Text style={[styles.hint, { color: colors.homeMuted }]}>
          {total === 0 ? 'Try a sharper photo, straight on, with the whole board in the frame.' : 'Tick the ones to add. Nothing is saved until you add them.'}
        </Text>
        {notices.map((t) => <Notice key={t} text={t} />)}

        {matched.length > 0 && (
          <>
            <GroupHeader title="Matched" count={matched.length} hint="Catalogue photo ready" />
            <View style={styles.grid}>
              {matched.map((p) => (
                <TouchableOpacity
                  key={p.key}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: p.selected }}
                  accessibilityLabel={[p.name, p.set, p.inCollection ? `in your collection as ${p.inCollection}` : null].filter(Boolean).join(', ')}
                  onPress={() => onToggle(p.key)}
                  style={[styles.tile, { backgroundColor: colors.homeSurface, borderColor: p.selected ? colors.homeCoral : colors.homeLine }]}
                >
                  <Thumb size={72} uri={p.imageUrl} icon="image" />
                  <View style={styles.tick2}><Tick on={p.selected} /></View>
                  <Text numberOfLines={2} style={[styles.pinName, { color: colors.homeInk }]}>{p.name}</Text>
                  {!!p.set && <Text numberOfLines={1} style={[styles.setName, { color: colors.homeMuted }]}>{p.set}</Text>}
                  {!!p.inCollection && <Text numberOfLines={1} style={[styles.setName, { color: colors.homeMuted }]}>In collection: {p.inCollection}</Text>}
                </TouchableOpacity>
              ))}
            </View>
          </>
        )}

        {needsPhoto.length > 0 && (
          <>
            <GroupHeader title="Matched, needs a photo" count={needsPhoto.length} hint="We have no catalogue photo yet. Your crop can help." />
            {needsPhoto.map((p) => (
              <View key={p.key} style={[styles.row, { backgroundColor: colors.homeSurface, borderColor: p.selected ? colors.homeCoral : colors.homeLine }]}>
                <Thumb size={64} uri={p.imageUrl} icon="crop" label="Crop from your board" />
                <View style={styles.flex}>
                  <Text numberOfLines={2} style={[styles.pinName, { color: colors.homeInk }]}>{p.name}</Text>
                  {!!p.set && <Text numberOfLines={1} style={[styles.setName, { color: colors.homeMuted }]}>{p.set}</Text>}
                  {!!p.inCollection && <Text numberOfLines={1} style={[styles.setName, { color: colors.homeMuted }]}>In collection: {p.inCollection}</Text>}
                  <View style={styles.rowAction}>
                    {p.sent ? (
                      <Chip label="Sent for review" icon="check" tone="owned" />
                    ) : (
                      <Button label={p.sending ? 'Sending…' : 'Send this photo'} icon="send" size="compact" variant="secondary" disabled={p.sending} onPress={() => onSend(p.key)} />
                    )}
                  </View>
                </View>
                <TouchableOpacity
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: p.selected }}
                  accessibilityLabel={`Add ${p.name}`}
                  onPress={() => onToggle(p.key)}
                  hitSlop={12}
                >
                  <Tick on={p.selected} />
                </TouchableOpacity>
              </View>
            ))}
          </>
        )}

        {notSure.length > 0 && (
          <>
            <GroupHeader title="Not sure" count={notSure.length} hint="Pick the closest, or tell us it's missing." />
            {notSure.map((p) => (
              <View key={p.key} style={[styles.row, styles.col, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
                <View style={styles.rowTop}>
                  <Thumb size={64} uri={p.cropUrl} icon="crop" label="Crop from your board" />
                  <Text style={[styles.hint, styles.flex, { color: colors.homeMuted }]}>
                    {p.guesses.length ? `Top ${p.guesses.length} guess${p.guesses.length === 1 ? '' : 'es'} for this pin` : "We couldn't identify this pin"}
                  </Text>
                </View>
                {p.guesses.map((g) => (
                  <Button key={g.pinId} label={g.label} variant="secondary" size="compact" align="start" trailingIcon="chevron-right" onPress={() => onPick(p.key, g.pinId)} />
                ))}
                <Button label={p.guesses.length ? 'None of these' : 'Suggest this pin'} variant="text" icon="plus-circle" onPress={() => onNone(p.key)} accessibilityLabel="None of these, suggest a missing pin" />
              </View>
            ))}
          </>
        )}
      </ScrollView>

      {matched.length + needsPhoto.length > 0 && (
        <View
          accessibilityLabel="Add selected pins as"
          style={[styles.bar, compact && styles.barCompact, { paddingBottom: (compact ? spacing.md : spacing.lg) + insets.bottom, backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
        >
          {!compact && <Text style={[styles.barLabel, { color: colors.homeMuted }]}>Add selected pins as</Text>}
          <SegmentedControl options={STATUS_OPTIONS} value={status} onChange={onStatus} />
          <Button label={n === 0 ? 'Tick pins to add' : `Add ${n} to collection`} icon="plus" disabled={n === 0 || adding} onPress={onAdd} />
        </View>
      )}
    </View>
  );
}

export function BoardProgress({ imageUrl, found, checked, onLeave }: { imageUrl: string | null; found: number; checked: number; onLeave: () => void }) {
  const colors = useColors();
  const pct = found ? Math.round((checked / found) * 100) : 0;
  return (
    <View style={[styles.centerCol, styles.scroll]}>
      <Thumb size={160} uri={imageUrl} icon="grid" label="Your board photo" />
      <Text accessibilityRole="header" accessibilityLiveRegion="polite" style={[styles.title, styles.centerText, { color: colors.homeInk }]}>Looking at your board…</Text>
      <Text style={[styles.hint, styles.centerText, { color: colors.homeMuted }]}>
        {found ? `Found ${found} pin${found === 1 ? '' : 's'}, checked ${checked}. ` : 'Finding the pins. '}A full board can take about a minute.
      </Text>
      <View style={[styles.track, { backgroundColor: colors.homeLine }]} accessibilityRole="progressbar" accessibilityLabel={found ? `${checked} of ${found} pins checked` : 'Finding pins'}>
        <View style={[styles.fill, { width: `${Math.max(pct, 6)}%`, backgroundColor: colors.homeCoral }]} />
      </View>
      <Text style={[styles.hint, styles.centerText, { color: colors.homeMuted }]}>You can leave this screen. Your board is kept under Your boards on the board scan screen.</Text>
      <Button label="Leave for now" variant="text" onPress={onLeave} />
    </View>
  );
}

const FAILURE_ICON_KIND: Record<BoardFailure['kind'], UserErrorKind> = {
  limit: 'limit', busy: 'limit', off: 'server', gone: 'server', auth: 'auth', photo: 'too_large', network: 'offline', server: 'server',
};

export function BoardFailureView({ failure, onRetry, secondary }: {
  failure: BoardFailure;
  onRetry?: () => void;
  secondary: { label: string; icon: React.ComponentProps<typeof Feather>['name']; onPress: () => void };
}) {
  return (
    <View style={styles.scroll}>
      <ErrorState
        error={{ kind: FAILURE_ICON_KIND[failure.kind], title: failure.title, message: failure.message, ...(failure.retry ? {} : { retry: false as const }) }}
        onRetry={failure.retry ? onRetry : undefined}
        secondary={secondary}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  scroll: { padding: spacing.lg, gap: spacing.md },
  centerCol: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.lg },
  centerText: { textAlign: 'center' },
  title: { fontSize: 22, fontFamily: 'Inter_700Bold' },
  hint: { fontSize: 13.5, lineHeight: 19, fontFamily: 'Inter_400Regular' },
  notice: { flexDirection: 'row', gap: spacing.sm, padding: spacing.md, borderRadius: radius.md, alignItems: 'flex-start' },
  groupHead: { marginTop: spacing.md, gap: 2 },
  groupTitle: { fontSize: 16, fontFamily: 'Inter_700Bold' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  tile: { width: '47.5%', flexGrow: 1, borderWidth: 1.5, borderRadius: radius.lg, padding: spacing.md, gap: 2, minWidth: 130 },
  tick2: { position: 'absolute', top: spacing.sm, right: spacing.sm },
  tick: { width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  pinName: { fontSize: 14, fontFamily: 'Inter_600SemiBold', marginTop: spacing.xs },
  setName: { fontSize: 12.5, fontFamily: 'Inter_400Regular' },
  row: { flexDirection: 'row', gap: spacing.md, borderWidth: 1.5, borderRadius: radius.lg, padding: spacing.md },
  col: { flexDirection: 'column' },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  rowAction: { marginTop: spacing.sm, alignItems: 'flex-start' },
  bar: { borderTopWidth: 1, padding: spacing.lg, gap: spacing.sm },
  barCompact: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.sm },
  barLabel: { fontSize: 12.5, fontFamily: 'Inter_600SemiBold' },
  track: { height: 8, borderRadius: 4, alignSelf: 'stretch', overflow: 'hidden' },
  fill: { height: 8, borderRadius: 4 },
});
