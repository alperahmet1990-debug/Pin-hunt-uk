/**
 * New in the catalogue — See all (#917): the pins collectors have just
 * photographed, most recent first (migration 131; every catalogue pin,
 * newest first, until it is applied), 30 at a time as the list scrolls. Opened from Home's "New in the
 * catalogue" row. Same tiles and taps as the row (components/NewPinTile).
 */
import React from 'react';
import { ActivityIndicator, FlatList, Platform, RefreshControl, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useColors } from '@/hooks/useColors';
import { useFeature } from '@/hooks/useFeature';
import { useNewestPins } from '@/hooks/useNewestPins';
import { NewPinTile, useOpenNewPin } from '@/components/NewPinTile';

const PAGE = 30;
const COLUMNS = 3;
const GAP = 12;
const SIDE = 16;

export default function NewPinsScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { enabled: canContribute } = useFeature('catalogue_contributions');
  const { rows, kind, loading, loadingMore, refreshing, hasMore, error, loadMore, refresh } = useNewestPins(PAGE);
  const open = useOpenNewPin(canContribute);
  const size = Math.floor((Math.min(width, 640) - SIDE * 2 - GAP * (COLUMNS - 1)) / COLUMNS);

  return (
    <FlatList
      testID="new-pins-list"
      style={{ flex: 1, backgroundColor: colors.homeBackground }}
      contentContainerStyle={{ padding: SIDE, paddingBottom: Platform.OS === 'web' ? 24 : insets.bottom + 16, gap: GAP }}
      columnWrapperStyle={{ gap: GAP }}
      numColumns={COLUMNS}
      data={rows}
      keyExtractor={p => p.id}
      renderItem={({ item }) => <NewPinTile pin={item} size={size} onPress={() => open(item)} />}
      onEndReached={() => { if (hasMore) void loadMore(); }}
      onEndReachedThreshold={0.5}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.homeCoral} />}
      ListHeaderComponent={
        <Text style={[styles.intro, { color: colors.homeMuted }]}>
          {kind === 'photos'
            ? 'Pins with new photos from collectors, most recent first.'
            : canContribute
            ? 'The latest pins added to the catalogue, newest first. Have one without a photo? Tap it to add the first photo.'
            : 'The latest pins added to the catalogue, newest first.'}
        </Text>
      }
      ListEmptyComponent={
        loading ? <ActivityIndicator color={colors.homeCoral} style={styles.state} />
          : error ? <Text style={[styles.state, styles.stateText, { color: colors.destructive }]}>{error}</Text>
          : <Text style={[styles.state, styles.stateText, { color: colors.homeMuted }]}>No pins yet.</Text>
      }
      ListFooterComponent={
        loadingMore ? <ActivityIndicator color={colors.homeCoral} style={styles.footer} />
          : error && rows.length > 0 ? <Text style={[styles.footer, styles.stateText, { color: colors.destructive }]}>{error}</Text>
          : null
      }
    />
  );
}

const styles = StyleSheet.create({
  intro: { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 19 },
  state: { marginTop: 32 },
  stateText: { fontSize: 14, fontFamily: 'Inter_500Medium', textAlign: 'center' },
  footer: { marginVertical: 16 },
});
