/**
 * Shared pieces of the Bulk Image Matcher's Live photos screen
 * (app/admin/bulk-images/live.tsx) and its panels: the small action button,
 * the filter chip, a status tag, and the photo row.
 *
 * A row shows a thumbnail, the pin title (opens the pin), one "route · time ·
 * who" line, an orange issue line when the photo needs fixing, and one
 * primary action. The rest of the row's actions (Take down, Publish new
 * photo, Remove, Reject…) sit behind "More", one tap in.
 */
import React, { useState } from 'react';
import { Image, Pressable, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius } from '@/constants/theme';

type FeatherName = React.ComponentProps<typeof Feather>['name'];

/** Every tap target here is at least this tall (or reaches it with hitSlop). */
export const MIN_TOUCH = 44;

/**
 * hitSlop that brings a one-line text link of this line height up to a
 * 44 pt target without changing how it looks (e.g. 19 pt line: 13 pt above
 * and below; 6 pt either side).
 */
export function linkHitSlop(lineHeight: number) {
  const v = Math.max(0, Math.ceil((MIN_TOUCH - lineHeight) / 2));
  return { top: v, bottom: v, left: 6, right: 6 };
}

export function Btn({ label, onPress, kind = 'secondary', disabled, icon, accessibilityLabel, testID }: {
  label: string; onPress: () => void; kind?: 'primary' | 'secondary' | 'danger'; disabled?: boolean;
  icon?: FeatherName; accessibilityLabel?: string; testID?: string;
}) {
  const colors = useColors();
  const bg = kind === 'primary' ? colors.homeCoral : 'transparent';
  const fg = kind === 'primary' ? colors.homeSurface : kind === 'danger' ? colors.destructive : colors.homeInk;
  const border = kind === 'primary' ? colors.homeCoral : kind === 'danger' ? colors.destructive : colors.homeLine;
  return (
    <TouchableOpacity testID={testID} onPress={onPress} disabled={disabled} accessibilityRole="button"
      accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled: !!disabled }}
      style={[styles.btn, { backgroundColor: bg, borderColor: border, opacity: disabled ? 0.5 : 1 }]}>
      {icon && <Feather name={icon} size={14} color={fg} />}
      <Text style={{ color: fg, fontFamily: 'Inter_600SemiBold', fontSize: 13 }}>{label}</Text>
    </TouchableOpacity>
  );
}

/** A filter chip: 36 pt pill, 44 pt target. */
export function FilterChip({ label, on, onPress, testID, accessibilityLabel }: {
  label: string; on: boolean; onPress: () => void; testID?: string; accessibilityLabel?: string;
}) {
  const colors = useColors();
  return (
    <Pressable testID={testID} onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: on }}
      accessibilityLabel={accessibilityLabel} hitSlop={{ top: 4, bottom: 4 }}
      style={[styles.chip, { borderColor: on ? colors.homeCoral : colors.homeLine, backgroundColor: on ? colors.homeAqua : 'transparent' }]}>
      <Text style={{ color: colors.homeInk, fontFamily: on ? 'Inter_600SemiBold' : 'Inter_500Medium', fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
}

export function Tag({ text, color }: { text: string; color: string }) {
  return (
    <View style={[styles.tag, { borderColor: color }]}>
      <Text style={[styles.tagText, { color }]}>{text}</Text>
    </View>
  );
}

export interface RowThumb { uri: string | null; label: string; caption?: string }
export interface RowAction { label: string; onPress: () => void; icon?: FeatherName; disabled?: boolean; kind?: 'primary' | 'secondary' | 'danger' }

/**
 * One photo (or pin) on Live photos. `more` holds the actions one tap in;
 * `children` (an error, a reason picker, a "Taken down" note) always shows.
 * `hideActions` hides the action row while something stands in its place
 * (a reason picker, a "replace the photo?" question).
 */
export function LiveRow({
  testID, thumbs, title, onOpen, meta, detail, issue, tags, primary, more, hideActions, children,
}: {
  testID?: string;
  thumbs: RowThumb[];
  title: string;
  onOpen?: () => void;
  meta: string;
  detail?: React.ReactNode;
  issue?: string | null;
  tags?: React.ReactNode;
  primary?: RowAction | null;
  more?: RowAction[];
  hideActions?: boolean;
  children?: React.ReactNode;
}) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const extra = (more ?? []).filter(Boolean);
  return (
    <View testID={testID} style={[styles.row, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
      <View style={styles.rowTop}>
        <View style={styles.thumbs}>
          {thumbs.map((t, i) => (
            <View key={i} style={styles.thumbCol}>
              <View style={[styles.thumb, { backgroundColor: colors.homeAqua }]}>
                {t.uri ? (
                  <Image source={{ uri: t.uri }} style={styles.thumbImg} resizeMode="contain" accessibilityLabel={t.label} />
                ) : <Feather name="image" size={18} color={colors.homeMuted} accessibilityLabel={t.label} />}
              </View>
              {t.caption ? <Text style={[styles.caption, { color: colors.homeMuted }]} numberOfLines={1}>{t.caption}</Text> : null}
            </View>
          ))}
        </View>
        <View style={{ flex: 1, gap: 2, minWidth: 0 }}>
          {onOpen ? (
            <Pressable onPress={onOpen} accessibilityRole="link" accessibilityLabel={`Open pin: ${title}`} hitSlop={linkHitSlop(TITLE_LINE)}>
              <Text style={[styles.title, { color: colors.homeInk }]} numberOfLines={2}>{title}</Text>
            </Pressable>
          ) : <Text style={[styles.title, { color: colors.homeMuted }]} numberOfLines={2}>{title}</Text>}
          <Text style={[styles.meta, { color: colors.homeMuted }]}>{meta}</Text>
          {detail}
          {issue ? (
            <View style={styles.issue}>
              <Feather name="alert-triangle" size={12} color={colors.wanted} />
              <Text style={[styles.meta, { color: colors.wanted, fontFamily: 'Inter_600SemiBold', flex: 1 }]}>{issue}</Text>
            </View>
          ) : null}
          {tags ? <View style={styles.wrap}>{tags}</View> : null}
        </View>
      </View>
      {children}
      {!hideActions && (primary || extra.length > 0) && (
        <View style={styles.wrap}>
          {primary && <Btn kind={primary.kind ?? 'primary'} icon={primary.icon} label={primary.label} disabled={primary.disabled} onPress={primary.onPress} />}
          {extra.length > 0 && (
            <Pressable onPress={() => setOpen((o) => !o)} accessibilityRole="button"
              accessibilityLabel={`${open ? 'Fewer' : 'More'} actions for ${title}`} accessibilityState={{ expanded: open }}
              style={styles.more}>
              <Text style={[styles.meta, { color: colors.homeCoralDeep, fontFamily: 'Inter_600SemiBold' }]}>{open ? 'Less' : 'More'}</Text>
              <Feather name={open ? 'chevron-up' : 'chevron-down'} size={14} color={colors.homeCoralDeep} />
            </Pressable>
          )}
        </View>
      )}
      {!hideActions && open && extra.length > 0 && (
        <View style={styles.wrap}>
          {extra.map((a) => <Btn key={a.label} kind={a.kind ?? 'secondary'} icon={a.icon} label={a.label} disabled={a.disabled} onPress={a.onPress} />)}
        </View>
      )}
    </View>
  );
}

const TITLE_LINE = 19;

export const liveStyles = StyleSheet.create({
  note: { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18 },
  meta: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 10, padding: 10 },
});

const styles = StyleSheet.create({
  btn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, minHeight: MIN_TOUCH },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, minHeight: 36, justifyContent: 'center' },
  tag: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  tagText: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  row: { borderWidth: 1, borderRadius: radius.md, padding: 10, gap: 10 },
  rowTop: { flexDirection: 'row', gap: 10 },
  thumbs: { flexDirection: 'row', gap: 6 },
  thumbCol: { alignItems: 'center', gap: 2 },
  thumb: { width: 64, height: 64, borderRadius: radius.sm, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  thumbImg: { width: '100%', height: '100%' },
  caption: { fontSize: 10, fontFamily: 'Inter_500Medium', maxWidth: 64 },
  title: { fontSize: 14, fontFamily: 'Inter_600SemiBold', lineHeight: TITLE_LINE },
  meta: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  issue: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  more: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: MIN_TOUCH, paddingHorizontal: 8 },
});
