/**
 * Permission to send photos to third-party AI services (#501, LP-1).
 *
 * App Review Guideline 5.1.2(i): before a photo leaves the device for an AI
 * service, the collector is told who receives it and agrees. Stored per user.
 *
 * Which services are named comes from the API server (#1174,
 * GET /ai-photo-providers, utils/aiPhotoProviders.ts): only those its settings
 * switch on. The stored value is the effective version (aiPhotoConsentVersion),
 * which changes with the copy or the provider list, so either asks again.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Bump when the sheet's copy changes. A change in the provider list changes
 * the effective version by itself (aiPhotoConsentVersion), no bump needed.
 */
export const AI_PHOTO_CONSENT_VERSION = '2026-11-28';

/**
 * Stable ids from GET /ai-photo-providers, in the order the sheet names them.
 * Keep in sync with AI_PHOTO_PROVIDER_IDS in
 * artifacts/api-server/src/services/aiPhotoProviders.ts (no shared lib holds it).
 */
export const AI_PHOTO_PROVIDER_IDS = ['openai', 'google_vision', 'google_vertex_ai', 'pixian'] as const;
export type AiPhotoProviderId = (typeof AI_PHOTO_PROVIDER_IDS)[number];

/** Fixed display names: only these are ever shown. */
export const AI_PHOTO_PROVIDER_NAMES: Record<AiPhotoProviderId, string> = {
  openai: 'OpenAI',
  google_vision: 'Google Cloud Vision',
  google_vertex_ai: 'Google Cloud Vertex AI',
  pixian: 'Pixian',
};

const IDENTIFY: AiPhotoProviderId[] = ['openai', 'google_vision', 'google_vertex_ai'];

/**
 * Known ids, de-duplicated, in display order. Unknown ids are dropped: the app
 * has no name for them (a new provider needs an app update naming it before
 * the server switches it on). Nothing known left means the list can't be
 * trusted, so the full list is used rather than naming no one.
 */
export function normalizeAiPhotoProviders(ids: readonly unknown[] | null | undefined): AiPhotoProviderId[] {
  const known = AI_PHOTO_PROVIDER_IDS.filter(id => (ids ?? []).includes(id));
  return known.length ? known : [...AI_PHOTO_PROVIDER_IDS];
}

const isFullList = (ids: readonly AiPhotoProviderId[]) => AI_PHOTO_PROVIDER_IDS.every(id => ids.includes(id));

/**
 * The version a stored permission must match. The full list keeps the plain
 * copy version, so permissions given before #1174 (which named all four)
 * stay valid; any other list adds its ids, so each list is agreed separately.
 */
export function aiPhotoConsentVersion(providers: readonly AiPhotoProviderId[]): string {
  const ids = normalizeAiPhotoProviders(providers);
  return isFullList(ids) ? AI_PHOTO_CONSENT_VERSION : `${AI_PHOTO_CONSENT_VERSION}:${ids.join('+')}`;
}

const listNames = (names: string[]) =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/** The sheet's main paragraph for these providers. The full list gives the copy agreed on #501. */
export function aiPhotoConsentBody(providers: readonly AiPhotoProviderId[]): string {
  const ids = normalizeAiPhotoProviders(providers);
  const identify = IDENTIFY.filter(id => ids.includes(id)).map(id => AI_PHOTO_PROVIDER_NAMES[id]);
  const parts = [
    identify.length ? `To identify your pin, PinHunt sends your photo to ${listNames(identify)}.` : '',
    ids.includes('pixian') ? 'To tidy up photos you add to the catalogue, we send them to Pixian.' : '',
    'Please photograph only the pin, and avoid faces, addresses or other personal details.',
  ];
  return parts.filter(Boolean).join(' ');
}

export const aiPhotoConsentKey = (userId: string) => `@pinhunt_ai_photo_consent_v1:${userId}`;

/**
 * Copy agreed on #501 (6 Nov 2026); Google Cloud Vertex AI added 28 Nov 2026
 * (look-alike search in scans, maintainer decision). `body` is the full-list
 * text; the sheet shows aiPhotoConsentBody(providers) for the live list.
 */
export const AI_PHOTO_CONSENT_COPY = {
  title: 'Before we check your photo',
  body:
    'To identify your pin, PinHunt sends your photo to OpenAI, Google Cloud Vision and Google Cloud Vertex AI. To tidy up photos you add to the catalogue, we send them to Pixian. Please photograph only the pin, and avoid faces, addresses or other personal details.',
  storage: 'PinHunt doesn’t save scan photos. Photos you submit are kept with your submission.',
  allow: 'Allow and continue',
  decline: 'Not now',
} as const;

/** Signed-out checks share one key, so they still ask. */
const keyFor = (userId: string | null | undefined) => aiPhotoConsentKey(userId || 'signed-out');

/** Without `providers`, checks against the full list (the plain copy version). */
export async function hasAiPhotoConsent(
  userId: string | null | undefined,
  providers: readonly AiPhotoProviderId[] = AI_PHOTO_PROVIDER_IDS,
): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(keyFor(userId))) === aiPhotoConsentVersion(providers);
  } catch {
    return false;
  }
}

export async function saveAiPhotoConsent(
  userId: string | null | undefined,
  providers: readonly AiPhotoProviderId[] = AI_PHOTO_PROVIDER_IDS,
): Promise<void> {
  try {
    await AsyncStorage.setItem(keyFor(userId), aiPhotoConsentVersion(providers));
  } catch {
    // Not remembered: the sheet simply asks again next time.
  }
}
