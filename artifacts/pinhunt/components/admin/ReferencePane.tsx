/**
 * The Pin & Pop picture beside a photo being edited (crop, erase, keep brush),
 * so the admin can see where the pin's edges are and how much of it to keep.
 * On a wide screen it sits to the left of the photo; on a phone, above it, smaller.
 * Pin & Pop pictures are admin-only references, never published (migration 042).
 */
import React from 'react';
import { Image, Text, View, useWindowDimensions } from 'react-native';
import { useColors } from '@/hooks/useColors';

/** Width the editors keep free for the picture on a wide screen. */
export const REFERENCE_W = 300;
/** Wide enough to put the picture beside the photo. */
export function referenceBeside(width: number): boolean { return width >= 1000; }

export function WithReference({ url, children }: { url?: string | null; children: React.ReactNode }) {
  const colors = useColors();
  const win = useWindowDimensions();
  if (!url) return <>{children}</>;
  const beside = referenceBeside(win.width);
  const picture = (
    <View style={{ gap: 4, alignItems: 'center', width: beside ? REFERENCE_W - 16 : '100%' }} testID="reference-pane">
      <Image source={{ uri: url }} resizeMode="contain" accessibilityLabel="Pin & Pop picture of this pin"
        style={{ width: '100%', height: beside ? 360 : 140, backgroundColor: '#ffffff', borderRadius: 8, borderWidth: 1, borderColor: colors.homeLine }} />
      <Text style={{ color: colors.homeMuted, fontSize: 12, fontFamily: 'Inter_400Regular', textAlign: 'center' }}>
        Pin & Pop: what the pin should look like
      </Text>
    </View>
  );
  return beside
    ? <View style={{ flexDirection: 'row', gap: 16, alignItems: 'flex-start', justifyContent: 'center' }}>{picture}<View>{children}</View></View>
    : <View style={{ gap: 8 }}>{picture}{children}</View>;
}

/** The editor sheet's max width: wider when the picture sits beside the photo. */
export function sheetMaxWidth(url: string | null | undefined, width: number): number {
  return url && referenceBeside(width) ? 680 + REFERENCE_W : 680;
}
