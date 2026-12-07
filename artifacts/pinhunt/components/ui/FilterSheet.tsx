/**
 * A single-choice filter list in a bottom sheet (set, year, edition…), with
 * an "All …" row and optional search. Shared by Browse Catalogue and the
 * contributor screen (#396). An item may carry a pin count, shown muted after
 * its label; search matches the label only, forgivingly (utils/filterSearch).
 * A searchable sheet opens full-height with the search box in the header row
 * (#985), so the list keeps most of the screen with the keyboard up; dragging
 * the list dismisses the keyboard.
 */
import React, { useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { Sheet } from '@/components/ui/Sheet';
import { radius, spacing } from '@/constants/theme';
import { localeFor, type HomeMarket } from '@/utils/format';
import { useFormatMarket } from '@/hooks/useFormatMarket';
import { filterByLabel } from '@/utils/filterSearch';

export function FilterSheet({ visible, title, searchable, items, value, onSelect, onClose, loading = false }: {
  visible: boolean;
  title: string;
  searchable: boolean;
  items: Array<{ value: string; label: string; count?: number }>;
  value: string | null;
  onSelect(value: string | null): void;
  onClose(): void;
  /** Choices are still loading: show a spinner under the search box. */
  loading?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    return filterByLabel(items, q);
  }, [items, q]);

  const close = () => { setQ(''); onClose(); };
  const pick = (v: string | null) => { setQ(''); onSelect(v); };

  const search = searchable ? <FilterSearchInput title={title} value={q} onChangeText={setQ} /> : undefined;

  return (
    <Sheet visible={visible} onClose={close} title={title} scroll={false} fullHeight={searchable} headerField={search}>
      <View style={[styles.sheetBody, searchable && styles.sheetBodyFull]}>
        <FilterOptionList
          title={title}
          items={shown}
          query={q}
          value={value}
          loading={loading}
          onSelect={pick}
          padBottom={searchable ? Math.max(insets.bottom, spacing.lg) : undefined}
        />
      </View>
    </Sheet>
  );
}

/** The search box of a searchable FilterSheet ("Search sets"). */
export function FilterSearchInput({ title, value, onChangeText }: { title: string; value: string; onChangeText(text: string): void }) {
  const colors = useColors();
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder={`Search ${title.toLowerCase()}s`}
      placeholderTextColor={colors.homeMuted}
      autoCorrect={false}
      accessibilityLabel={`Search ${title.toLowerCase()}s`}
      style={[styles.sheetSearch, { color: colors.homeInk, borderColor: colors.homeLine, backgroundColor: colors.homeAqua }]}
    />
  );
}

/**
 * The list inside FilterSheet: an "All …" row, then the (already searched)
 * choices with counts, a tick on the current one, and a "no match" line.
 * Also used by the Browse Catalogue Filters screen's set list (#986).
 */
export function FilterOptionList({ title, items, query, value, loading, onSelect, padBottom }: {
  title: string;
  /** The choices to show, already narrowed by `query` (filterByLabel). */
  items: Array<{ value: string; label: string; count?: number }>;
  query: string;
  value: string | null;
  loading: boolean;
  onSelect(value: string | null): void;
  /** Bottom padding for a full-height list (home indicator). */
  padBottom?: number;
}) {
  const colors = useColors();
  const market = useFormatMarket();
  if (loading) {
    return <ActivityIndicator accessibilityLabel={`Loading ${title.toLowerCase()}s`} color={colors.homeCoral} style={styles.loading} />;
  }
  return (
    <FlatList
      data={[{ value: '', label: `All ${title.toLowerCase()}s` }, ...items] as Array<{ value: string; label: string; count?: number }>}
      keyExtractor={item => item.value || '__all'}
      keyboardShouldPersistTaps="handled"
      testID="filter-sheet-list"
      keyboardDismissMode="on-drag"
      // Full-height: the Sheet leaves the bottom inset to the list, so the
      // rows scroll to the keyboard edge and clear the home indicator.
      contentContainerStyle={padBottom !== undefined ? { paddingBottom: padBottom } : undefined}
      ListFooterComponent={query.trim() && items.length === 0 ? (
        <Text style={[styles.noMatch, { color: colors.homeMuted }]}>
          No {title.toLowerCase()}s match “{query.trim()}”. Try fewer words.
        </Text>
      ) : null}
      renderItem={({ item }) => {
        const active = item.value ? item.value === value : value === null;
        return (
          <TouchableOpacity
            onPress={() => onSelect(item.value || null)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={item.count !== undefined ? `${item.label}, ${pinCount(item.count, market)}` : item.label}
            style={[styles.sheetRow, { borderBottomColor: colors.homeLine }]}
          >
            <Text style={[styles.sheetRowLabel, { color: colors.homeInk }]} numberOfLines={2}>{item.label}</Text>
            {item.count !== undefined && (
              <Text style={[styles.sheetRowCount, { color: colors.homeMuted }]}>{item.count.toLocaleString(localeFor(market))}</Text>
            )}
            {active && <Feather name="check" size={16} color={colors.homeCoral} />}
          </TouchableOpacity>
        );
      }}
    />
  );
}

const pinCount = (n: number, market: HomeMarket) => `${n.toLocaleString(localeFor(market))} ${n === 1 ? 'pin' : 'pins'}`;

const styles = StyleSheet.create({
  loading: { paddingVertical: spacing.xl },
  noMatch: { paddingVertical: spacing.lg, fontSize: 14, fontFamily: 'Inter_400Regular', textAlign: 'center' },
  sheetBody: { flexShrink: 1, gap: spacing.md },
  sheetBodyFull: { flex: 1 },
  sheetSearch: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: spacing.md, height: 44, fontSize: 15, fontFamily: 'Inter_400Regular' },
  sheetRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, paddingVertical: 13, borderBottomWidth: StyleSheet.hairlineWidth },
  sheetRowLabel: { flex: 1, fontSize: 15, fontFamily: 'Inter_400Regular' },
  sheetRowCount: { fontSize: 13, fontFamily: 'Inter_400Regular', fontVariant: ['tabular-nums'] },
});
