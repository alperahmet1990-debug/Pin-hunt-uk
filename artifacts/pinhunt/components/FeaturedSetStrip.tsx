/**
 * Home: one featured catalogue set in a scrolling row, in place of "New in
 * the catalogue" (NewPinsStrip). The maintainer picks the set
 * (HOME_FEATURED_SET) because the newest pins' photos weren't good enough to
 * lead Home with.
 *
 * Heading is the set's name; See all opens the set page. Tiles and taps work
 * as in NewPinsStrip (NewPinTile), without the set line under each pin: a pin without a photo shows "Add photo"
 * and, for photo contributors, opens the photo contribution flow.
 *
 * If the set has no pins (a renamed set, mock mode, or a load error), Home
 * falls back to NewPinsStrip, so the section never just disappears.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { CatalogueBrowsePin } from '@workspace/pin-repository';
import { useColors } from '@/hooks/useColors';
import { useFeature } from '@/hooks/useFeature';
import { usePinCatalogue } from '@/context/PinCatalogueContext';
import { Button } from '@/components/ui/Button';
import { NewPinTile, useOpenNewPin } from '@/components/NewPinTile';
import { NewPinsStrip } from '@/components/NewPinsStrip';

/** The catalogue set shown on Home: its pins.collection name, as on the pin page. */
export const HOME_FEATURED_SET = 'The Muppets Collection - Selfridges';

/**
 * The name as typed plus its dash spellings (-, – and —): a set name is
 * matched exactly, and a pin page doesn't show which dash the catalogue uses.
 */
export function setNameSpellings(name: string): string[] {
  return [...new Set([name, ...['-', '\u2013', '\u2014'].map(d => name.replace(/\s[-\u2013\u2014]\s/g, ` ${d} `))])];
}

const STRIP_SIZE = 12;

export function FeaturedSetStrip({ setName = HOME_FEATURED_SET }: { setName?: string }) {
  const colors = useColors();
  const router = useRouter();
  const { enabled: canContribute } = useFeature('catalogue_contributions');
  const { pins, ensureCollections } = usePinCatalogue();
  const open = useOpenNewPin(canContribute);
  const [settled, setSettled] = useState(false);

  const spellings = useMemo(() => setNameSpellings(setName), [setName]);

  useEffect(() => {
    let cancelled = false;
    ensureCollections(spellings)
      .catch(() => {})
      .finally(() => { if (!cancelled) setSettled(true); });
    return () => { cancelled = true; };
  }, [ensureCollections, spellings]);

  // The spelling the catalogue actually uses: the first one with pins.
  const shownName = useMemo(() => spellings.find(n => pins.some(p => p.collection === n)) ?? setName, [spellings, pins, setName]);
  const rows = useMemo<CatalogueBrowsePin[]>(
    () => pins
      .filter(p => p.collection === shownName)
      .slice(0, STRIP_SIZE)
      .map(p => ({ id: p.id, title: p.title, setName: p.collection, brand: p.brand, imageUrl: p.imageUrl })),
    [pins, shownName],
  );

  if (rows.length === 0) return settled ? <NewPinsStrip /> : null;

  return (
    <View testID="home-featured-set" style={styles.section}>
      <View style={styles.head}>
        <View style={styles.flex}>
          <Text accessibilityRole="header" numberOfLines={2} style={[styles.title, { color: colors.homeInk }]}>{shownName}</Text>
          <Text style={[styles.sub, { color: colors.homeMuted }]} numberOfLines={1}>Featured set</Text>
        </View>
        <Button
          variant="text"
          label="See all"
          accessibilityLabel={`See all of ${shownName}`}
          onPress={() => router.push({ pathname: '/set/[collection]', params: { collection: shownName } })}
          style={styles.seeAll}
        />
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} style={styles.scroller}>
        {rows.map(pin => <NewPinTile key={pin.id} pin={pin} size={104} showSet={false} onPress={() => open(pin)} />)}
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
