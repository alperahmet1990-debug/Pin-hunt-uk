/**
 * WallPhotoImage — a wall photo from the private wall-photos bucket (123),
 * loaded through a signed URL (useWallPhotoUrl). Shows the background
 * colour until the URL is ready, or if the viewer may not see the photo.
 */
import React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { Image, type ImageLoadEventData, type ImageStyle } from 'expo-image';
import { useWallPhotoUrl } from '@/utils/communityPhoto';
import { isDemoMode } from '@/lib/demoMode';
import { DEMO_WALL_IMAGES } from '@/lib/demoWalls';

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
  // Screenshot demo only: bundled board photos instead of signed URLs.
  const demo = isDemoMode ? DEMO_WALL_IMAGES[path] : undefined;
  const uri = useWallPhotoUrl(demo ? undefined : path);
  if (demo) {
    return (
      <Image source={demo} style={style} contentFit={contentFit} accessible={accessible}
        accessibilityLabel={accessibilityLabel} testID={testID} onLoad={onLoad} />
    );
  }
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
