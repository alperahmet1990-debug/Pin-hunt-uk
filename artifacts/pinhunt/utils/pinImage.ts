import type { ImageSourcePropType } from 'react-native';
import type { CataloguePin } from '@workspace/pin-repository';

/**
 * Returns a React Native ImageSourcePropType for a catalogue pin.
 * Uses the remote imageUrl when available; falls back to a bundled placeholder.
 *
 * All components must call this instead of accessing pin.imageUrl directly
 * so the fallback logic is centralised.
 */
export function getPinImageSource(pin: CataloguePin): ImageSourcePropType {
  if (pin.imageUrl) {
    return { uri: pin.imageUrl };
  }
  return PLACEHOLDER_IMAGE;
}

// Single bundled placeholder used when a pin has no catalogue image yet.
// PinImage draws NoPhotoPlaceholder in its place (theme-aware, UX-066);
// the PNG is the same design in light mode, for anything that loads it raw.
// A neutral "no photo" image — never a real pin's photo, so a missing
// catalogue image is never mistaken for that pin's genuine artwork.
// eslint-disable-next-line @typescript-eslint/no-require-imports
export const PLACEHOLDER_IMAGE = require('../assets/images/pins/pin-image-unavailable.png') as ImageSourcePropType;

// ─── Small copies (#40) ──────────────────────────────────────────────────────
// Photos in the public pin-catalogue bucket have 256 px and 512 px copies at
// thumbs/<width>/<same path> (api-server services/catalogueThumbs.ts). A list
// row or grid tile doesn't need the full photo (up to 1280 px).

const CATALOGUE_MARKER = '/storage/v1/object/public/pin-catalogue/';

/** The largest on-screen side (pt) each copy covers: about 2.5 pixels per point. */
export const THUMB_SIZES = [
  { width: 256, maxPt: 100 },
  { width: 512, maxPt: 200 },
] as const;

/**
 * The URL to load for a catalogue photo shown at `sizePt` points: a small copy
 * when one is big enough, else the photo itself. Only for photos in our
 * pin-catalogue bucket; any other URL (or no size) comes back as it is.
 * Keeps the ?v= of a replaced photo, so its copies refresh with it.
 */
export function pinImageUriForSize(uri: string, sizePt: number | undefined): string {
  if (!sizePt || sizePt <= 0) return uri;
  const at = uri.indexOf(CATALOGUE_MARKER);
  if (at < 0) return uri;
  const path = uri.slice(at + CATALOGUE_MARKER.length);
  if (!path || path.startsWith('thumbs/')) return uri;
  const fit = THUMB_SIZES.find((t) => sizePt <= t.maxPt);
  if (!fit) return uri;
  return `${uri.slice(0, at + CATALOGUE_MARKER.length)}thumbs/${fit.width}/${path}`;
}
