import { Linking, Platform } from 'react-native';
import { isSafeListingUrl } from '@/utils/safeListingUrl';

/**
 * Open an admin listing link (eBay or Pin & Pop). On web it opens a new tab
 * with `noopener`, so the admin page stays put. On native it hands the link
 * to the system. Unsafe links are ignored (see isSafeListingUrl).
 */
export function openListingUrl(url: string): void {
  if (!isSafeListingUrl(url)) return;
  if (Platform.OS === 'web') window.open(url, '_blank', 'noopener');
  else Linking.openURL(url).catch(() => {});
}
