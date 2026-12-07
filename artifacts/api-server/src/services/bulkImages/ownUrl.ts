/** Bulk Image Matcher: recognising an item's own published files on a pin. */

/** Is this public URL one of this item's own publishes (bulk-<item>.jpg, -crop.jpg or -<hash>.jpg)? */
export function isOwnPublicUrl(url: string | null | undefined, pinId: string, itemId: string): boolean {
  if (!url) return false;
  const marker = `/pin-catalogue/${pinId}/bulk-${itemId}`;
  const at = url.indexOf(marker);
  if (at < 0) return false;
  const next = url.charAt(at + marker.length);
  return next === "." || next === "-";
}
