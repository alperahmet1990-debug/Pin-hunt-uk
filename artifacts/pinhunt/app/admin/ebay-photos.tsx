/**
 * Admin → eBay Seller Photos. App Creator only (the layout and the API both refuse anyone else).
 *
 * Its own page for checking the photos the matcher took from authorised eBay
 * sellers' listings and put on catalogue pins (only eBay listings: a seller's
 * own uploaded files and board photos are not here). A chip per seller along
 * the top; that seller's photos below. Each photo opens large beside the Pin &
 * Pop picture of the pin, with how it was matched and what the listing said,
 * and Keep / Remove / Crop & straighten.
 *
 * The same review is also under Live photos → eBay, to check.
 * API: routes/bulk-images.ts /review/*, /items/:id/crop, /items/:id/publish.
 */
import React from 'react';
import { Platform, ScrollView, StyleSheet, Text } from 'react-native';
import { Stack } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { EbayReviewPanel } from '@/components/admin/live/EbayReviewPanel';

export default function EbaySellerPhotosScreen() {
  const colors = useColors();
  return (
    <>
      <Stack.Screen options={{ title: 'eBay Seller Photos' }} />
      <ScrollView style={{ flex: 1, backgroundColor: colors.homeBackground }} contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled" testID="ebay-photos-screen">
        <Text style={[styles.hint, { color: colors.homeMuted }]}>
          Photos taken from eBay sellers&apos; listings and put on catalogue pins. Pick a seller, open a photo, and check it
          against the Pin &amp; Pop picture. Photos stay on their pins while you check them; only Remove takes one down.
        </Text>
        <EbayReviewPanel sellerLayout="chips" />
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12, paddingBottom: Platform.OS === 'web' ? 32 : 48, maxWidth: 1400, width: '100%', alignSelf: 'center' },
  hint: { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18 },
});
