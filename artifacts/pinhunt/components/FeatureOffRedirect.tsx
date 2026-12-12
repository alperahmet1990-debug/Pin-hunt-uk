import { useEffect } from 'react';
import { useRouter, type Href } from 'expo-router';

/**
 * Rendered by a route whose feature flag is off (see constants/features.ts).
 * Goes back, or to `fallback` (Home by default) when there is nothing to go
 * back to (a cold deep link or web URL).
 */
export function FeatureOffRedirect({ fallback = '/' }: { fallback?: Href } = {}) {
  const router = useRouter();
  useEffect(() => {
    if (router.canGoBack()) router.back();
    else router.replace(fallback);
  }, [router, fallback]);
  return null;
}
