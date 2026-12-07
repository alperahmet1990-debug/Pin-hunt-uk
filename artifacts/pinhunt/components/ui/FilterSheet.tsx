/**
 * A single-choice filter list in a bottom sheet (set, year, edition…), with
 * an "All …" row and optional search. Shared by Browse Catalogue and the
 * contributor screen (#396). An item may carry a pin count, shown muted after
 * its label; search matches the label only, forgivingly (utils/filterSearch).
 */
import React, { useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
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
  const colors = useColors();
  const market = useFormatMarket();
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    return filterByLabel(items, q);
  }, [items, q]);

  const close = () => { setQ(''); onClose(); };
  const pick = (v: string | null) => { setQ(''); onSelect(v); };

  return (
    <Sheet visible={visible} onClose={close} title={title} scroll={false}>
      <View style={styles.sheetBody}>
        {searchable && (
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder={`Search ${title.toLowerCase()}s`}
            placeholderTextColor={colors.homeMuted}
            autoCorrect={false}
            style={[styles.sheetSearch, { color: colors.homeInk, borderColor: colors.homeLine, backgroundColor: colors.homeAqua }]}
          />
        )}
        {loading ? (
          <ActivityIndicator accessibilityLabel={`Loading ${title.toLowerCase()}s`} color={colors.homeCoral} style={styles.loading} />
        ) : (
        <FlatList
          data={[{ value: '', label: `All ${title.toLowerCase()}s` }, ...shown] as Array<{ value: string; label: string; count?: number }>}
          keyExtractor={item => item.value || '__all'}
          keyboardShouldPersistTaps="handled"
          ListFooterComponent={q.trim() && shown.length === 0 ? (
            <Text style={[styles.noMatch, { color: colors.homeMuted }]}>
              No {title.toLowerCase()}s match “{q.trim()}”. Try fewer words.
            </Text>
          ) : null}
          renderItem={({ item }) => {
            const active = item.value ? item.value === value : value === null;
            return (
              <TouchableOpacity
                onPress={() => pick(item.value || null)}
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
        )}
      </View>
    </Sheet>
  );
}

const pinCount = (n: number, market: HomeMarket) => `${n.toLocaleString(localeFor(market))} ${n === 1 ? 'pin' : 'pins'}`;

const styles = StyleSheet.create({
  loading: { paddingVertical: spacing.xl },
  noMatch: { paddingVertical: spacing.lg, fontSize: 14, fontFamily: 'Inter_400Regular', textAlign: 'center' },
  sheetBody: { flexShrink: 1, gap: spacing.md },
  sheetSearch: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: spacing.md, height: 40, fontSize: 15, fontFamily: 'Inter_400Regular' },
  sheetRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, paddingVertical: 13, borderBottomWidth: StyleSheet.hairlineWidth },
  sheetRowLabel: { flex: 1, fontSize: 15, fontFamily: 'Inter_400Regular' },
  sheetRowCount: { fontSize: 13, fontFamily: 'Inter_400Regular', fontVariant: ['tabular-nums'] },
});
