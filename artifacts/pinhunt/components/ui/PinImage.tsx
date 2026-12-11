/**
 * PinImage — every catalogue pin image goes through here (B-P1-14a, #39).
 * expo-image with a memory + disk cache, so a pin's photo downloads once
 * per device instead of on every view, and a recyclingKey so recycled list
 * cells never flash the previous pin's photo.
 *
 * A pin with no photo (PLACEHOLDER_IMAGE) gets NoPhotoPlaceholder instead,
 * drawn in code and read as "No photo yet" (UX-066, #308).
 *
 * Shown small (a fixed width/height up to 200 pt in `style`), a photo in
 * our catalogue bucket loads its 256 or 512 px copy instead of the full
 * photo (#40, pinImageUriForSize). If that copy isn't there (a photo
 * published before copies were made), it falls back to the full photo.
 *
 * Not for user photos (community posts, uploads, private submissions):
 * those aren't catalogue images and some use short-lived signed URLs.
 */
import React, { useState } from 'react';
import { StyleSheet, type ImageSourcePropType } from 'react-native';
import { Image, type ImageProps } from 'expo-image';
import { PLACEHOLDER_IMAGE, pinImageUriForSize } from '@/utils/pinImage';
import { NO_PHOTO_LABEL, NoPhotoPlaceholder } from './NoPhotoPlaceholder';

export type PinImageProps = Omit<ImageProps, 'source' | 'cachePolicy' | 'recyclingKey'> & {
  source: ImageSourcePropType;
  /** Defaults to the image URL; pass the pin id when the URL can be shared. */
  recyclingKey?: string;
};

/** The URL of a remote source, if it has one. */
function sourceUri(source: ImageSourcePropType): string | undefined {
  if (source && typeof source === 'object' && !Array.isArray(source) && 'uri' in source) {
    return source.uri ?? undefined;
  }
  return undefined;
}

/** The larger fixed side of a style (pt), if it sets numeric width/height. */
function displaySize(style: ImageProps['style']): number | undefined {
  const flat = StyleSheet.flatten(style as Parameters<typeof StyleSheet.flatten>[0]) as { width?: unknown; height?: unknown } | undefined;
  const sides = [flat?.width, flat?.height].filter((v): v is number => typeof v === 'number');
  return sides.length ? Math.max(...sides) : undefined;
}

export function PinImage({ source, recyclingKey, contentFit = 'cover', onError, ...rest }: PinImageProps) {
  const uri = sourceUri(source);
  const small = uri ? pinImageUriForSize(uri, displaySize(rest.style)) : undefined;
  // The small copy that failed to load (no copy yet): show the full photo instead.
  const [failed, setFailed] = useState<string | null>(null);
  const useSmall = !!small && small !== uri && failed !== small;

  if (source === PLACEHOLDER_IMAGE) {
    const { style, accessibilityLabel, accessible, testID } = rest;
    return (
      <NoPhotoPlaceholder
        style={style as React.ComponentProps<typeof NoPhotoPlaceholder>['style']}
        accessible={accessible !== false}
        accessibilityLabel={accessibilityLabel ? `${accessibilityLabel}. ${NO_PHOTO_LABEL}` : NO_PHOTO_LABEL}
        testID={testID}
      />
    );
  }
  return (
    <Image
      {...rest}
      source={useSmall ? { ...(source as object), uri: small } : (source as ImageProps['source'])}
      contentFit={contentFit}
      cachePolicy="memory-disk"
      recyclingKey={recyclingKey ?? uri}
      onError={(e) => {
        if (useSmall) { setFailed(small!); return; }
        onError?.(e);
      }}
    />
  );
}
