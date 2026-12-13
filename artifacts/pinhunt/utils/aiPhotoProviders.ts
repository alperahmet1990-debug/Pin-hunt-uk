/**
 * The AI services the API server says a photo can reach (#1174), for the AI
 * photo consent. GET /ai-photo-providers returns stable ids only.
 *
 * Fallback: if the server can't be reached, answers badly or takes longer
 * than PROVIDERS_TIMEOUT_MS, the full list is used. Naming a service that is
 * switched off is safe; leaving out one that is on is not. A failed answer is
 * not remembered, so the next photo asks the server again; a good answer is
 * kept for the session.
 */
import { API_BASE } from '@/lib/apiBase';
import { AI_PHOTO_PROVIDER_IDS, normalizeAiPhotoProviders, type AiPhotoProviderId } from '@/utils/aiPhotoConsent';

export const PROVIDERS_TIMEOUT_MS = 4_000;

let cached: Promise<AiPhotoProviderId[]> | null = null;

async function fetchProviders(): Promise<AiPhotoProviderId[] | null> {
  // One timeout: aborting rejects the fetch, which falls back below.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROVIDERS_TIMEOUT_MS);
  try {
    const res = await fetch(`${API_BASE}/ai-photo-providers`, { signal: ctrl.signal });
    if (!res.ok) return null;
    const body = (await res.json()) as { providers?: unknown };
    if (!Array.isArray(body?.providers)) return null;
    return normalizeAiPhotoProviders(body.providers);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function loadAiPhotoProviders(): Promise<AiPhotoProviderId[]> {
  if (!cached) {
    const attempt = fetchProviders().then(list => {
      if (!list) cached = null; // try again next time
      return list ?? [...AI_PHOTO_PROVIDER_IDS];
    });
    cached = attempt;
  }
  return cached;
}

/** Tests only. */
export function resetAiPhotoProvidersCache() {
  cached = null;
}
