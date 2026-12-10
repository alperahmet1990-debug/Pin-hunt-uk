/**
 * The bulk batch screen's header (#1055): how far the batch is ("486 of 800
 * done"), a strip while photos are still being matched, and one switch:
 * Check / Problems / All. Replaces the stage chips and the six tabs.
 */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius, spacing } from '@/constants/theme';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import type { BatchView } from '@/components/admin/bulkMatcher';

export function BulkBatchHeader({
  done, total, matching, counts, view, onView, onMatching, readyToPublish, cleaning = 0, onPublish, mode, onMode, meta,
}: {
  done: number;
  total: number;
  /** Photos queued or being matched. */
  matching: number;
  counts: { check: number; problems: number; all: number };
  view: BatchView;
  onView: (v: BatchView) => void;
  onMatching: () => void;
  /** Cleaned photos waiting to be published. */
  readyToPublish: number;
  /** Confirmed photos still being cleaned (shown when none are ready yet). */
  cleaning?: number;
  onPublish: () => void;
  /** Check cards, or the older one-photo-at-a-time review. */
  mode: 'cards' | 'one';
  onMode: (m: 'cards' | 'one') => void;
  meta?: string;
}) {
  const colors = useColors();
  return (
    <View style={{ gap: spacing.md }}>
      <View style={styles.row}>
        <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
          <Text style={[styles.done, { color: colors.homeInk }]} accessibilityRole="header">
            {done.toLocaleString()} of {total.toLocaleString()} done
          </Text>
          {meta ? <Text style={[styles.meta, { color: colors.homeMuted }]} numberOfLines={2}>{meta}</Text> : null}
        </View>
        {readyToPublish > 0 || cleaning > 0 ? (
          <Pressable onPress={onPublish} accessibilityRole="button" hitSlop={10} style={styles.link}>
            <Feather name="upload" size={13} color={colors.homeCoralDeep} />
            <Text style={[styles.linkText, { color: colors.homeCoralDeep }]}>{readyToPublish > 0 ? `Publish ${readyToPublish}` : `Cleaning ${cleaning}`}</Text>
          </Pressable>
        ) : null}
        {view === 'check' ? (
          <Pressable onPress={() => onMode(mode === 'cards' ? 'one' : 'cards')} accessibilityRole="button" hitSlop={10} style={styles.link}>
            <Feather name={mode === 'cards' ? 'square' : 'grid'} size={13} color={colors.homeCoralDeep} />
            <Text style={[styles.linkText, { color: colors.homeCoralDeep }]}>{mode === 'cards' ? 'One at a time' : 'Check cards'}</Text>
          </Pressable>
        ) : null}
      </View>

      {matching > 0 ? (
        <Pressable
          onPress={onMatching}
          accessibilityRole="button"
          accessibilityHint="Shows the photos being matched"
          style={[styles.strip, { backgroundColor: colors.homeAqua, borderColor: colors.homeCoral + '55' }]}
        >
          <ActivityIndicator size="small" color={colors.homeCoral} />
          <Text style={[styles.stripText, { color: colors.homeInk }]}>
            Matching {matching} more in the background · new ones appear here
          </Text>
          <Feather name="chevron-right" size={16} color={colors.homeMuted} />
        </Pressable>
      ) : null}

      <SegmentedControl
        value={view}
        onChange={onView}
        options={[
          { value: 'check', label: `Check ${counts.check}`, tone: 'coral' },
          { value: 'problems', label: `Problems ${counts.problems}`, tone: 'coral' },
          { value: 'all', label: `All ${counts.all}`, tone: 'coral' },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.md },
  done: { fontSize: 17, fontFamily: 'Inter_700Bold' },
  meta: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  link: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 32 },
  linkText: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  strip: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderWidth: 1, borderRadius: radius.md, paddingHorizontal: spacing.md, minHeight: 44 },
  stripText: { flex: 1, fontSize: 13, fontFamily: 'Inter_500Medium', lineHeight: 18 },
});
