/**
 * WallPhotoImage — a wall photo from the private wall-photos bucket (123),
 * loaded through a signed URL (useWallPhotoUrl). Shows the background
 * colour until the URL is ready, or if the viewer may not see the photo.
 */
import React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { Image, type ImageLoadEventData, type ImageStyle } from 'expo-image';
import { useWallPhotoUrl } from '@/utils/communityPhoto';

export function WallPhotoImage({
  path,
  style,
  contentFit = 'cover',
  accessibilityLabel,
  accessible,
  testID,
  onLoad,
}: {
  path: string;
  style: StyleProp<ImageStyle>;
  contentFit?: 'cover' | 'contain';
  accessibilityLabel?: string;
  accessible?: boolean;
  testID?: string;
  onLoad?: (e: ImageLoadEventData) => void;
}) {
  const uri = useWallPhotoUrl(path);
  if (!uri) {
    return (
      <View
        style={style as StyleProp<ViewStyle>}
        accessible={accessible}
        accessibilityLabel={accessibilityLabel}
        testID={testID}
      />
    );
  }
  return (
    <Image
      // The signed URL changes when re-signed; the path keeps the cache hit.
      source={{ uri, cacheKey: `wall:${path}` }}
      recyclingKey={path}
      style={style}
      contentFit={contentFit}
      accessible={accessible}
      accessibilityLabel={accessibilityLabel}
      testID={testID}
      onLoad={onLoad}
    />
  );
}
