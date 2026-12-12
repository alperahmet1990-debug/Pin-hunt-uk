/**
 * Home "New in the catalogue" (#917): the pins collectors have just
 * photographed (migration 131; the newest pins until it is applied), for
 * every collector, in one scrolling row. Pins with a photo show it; pins without
 * one show an "Add photo" placeholder. Tapping a pin without a photo opens
 * the photo contribution flow for photo contributors
 * ('catalogue_contributions' flag) and the pin page for everyone else; See
 * all opens the full newest-first list (app/new-pins.tsx).
 *
 * Pin & Pop's own images are never shown (licence: reference only): the
 * rows carry only pins.image_url, PinHunt's own catalogue photos.
 * Hidden while loading, on an error, or when there is nothing to show: it is
 * an optional section of Home.
 */
import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { useFeature } from '@/hooks/useFeature';
import { useNewestPins } from '@/hooks/useNewestPins';
import { Button } from '@/components/ui/Button';
import { NewPinTile, useOpenNewPin } from '@/components/NewPinTile';

const STRIP_SIZE = 12;

export function NewPinsStrip() {
  const colors = useColors();
  const router = useRouter();
  const { enabled: canContribute } = useFeature('catalogue_contributions');
  const { rows, kind } = useNewestPins(STRIP_SIZE);
  const open = useOpenNewPin(canContribute);

  if (rows.length === 0) return null;

  return (
    <View testID="home-new-pins" style={styles.section}>
      <View style={styles.head}>
        <View style={styles.flex}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.homeInk }]}>New in the catalogue</Text>
          <Text style={[styles.sub, { color: colors.homeMuted }]} numberOfLines={1}>
            {kind === 'photos'
              ? 'Freshly photographed by collectors'
              : canContribute ? 'Just added. No photo yet? Add the first one' : 'The latest pins added'}
          </Text>
        </View>
        <Button variant="text" label="See all" accessibilityLabel="See all new pins" onPress={() => router.push('/new-pins')} style={styles.seeAll} />
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} style={styles.scroller}>
        {rows.map(pin => <NewPinTile key={pin.id} pin={pin} size={104} onPress={() => open(pin)} />)}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginTop: 6, gap: 10 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 2 },
  flex: { flex: 1, minWidth: 0 },
  title: { fontSize: 17, fontFamily: 'Inter_700Bold', letterSpacing: -0.3 },
  sub: { fontSize: 12, fontFamily: 'Inter_500Medium', marginTop: 2 },
  seeAll: { marginVertical: -12, marginRight: -8 },
  // Bleed to the screen edges (Home has 16px side padding) so the row scrolls edge to edge.
  scroller: { marginHorizontal: -16 },
  row: { paddingHorizontal: 16, gap: 10 },
});
