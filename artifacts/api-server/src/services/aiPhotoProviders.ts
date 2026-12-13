/**
 * Which third-party AI services a collector's photo can reach on this server
 * (#1174). The app's AI photo consent names exactly these, so it follows the
 * server's own settings rather than a list kept by hand.
 *
 * Only stable ids leave the server: never a key, a value or a project name.
 *
 *   openai            scan, add-pin and board identification     OPENAI_API_KEY
 *   google_vision     scan text and logo reading (OCR)           GOOGLE_APPLICATION_CREDENTIALS_JSON
 *   google_vertex_ai  look-alike picture search                  picture index on (PICTURE_INDEX_ENABLED
 *                                                                 + Google credentials with a project) and
 *                                                                 SCAN_PICTURE_SEARCH=true or collector
 *                                                                 board scans on (BOARD_SCAN_COLLECTOR_ENABLED)
 *   pixian            photo clean-up for submissions and         PIXIAN_API_ID + PIXIAN_API_SECRET, not
 *                     contributions                              blocked by test mode in production
 *
 * SCAN_ALWAYS_COMPARE only changes how OpenAI is used (comparing the photo
 * with reference pictures); it adds no provider.
 *
 * Each check mirrors the switch its code path uses (isAiConfigured,
 * google-vision getClient, scanPictureSearchOn / matchDeps, pixianConfigured).
 * Keep them in step when a path changes.
 */
import { pictureIndexConfigured } from "./pictureIndex/vertex";
import { collectorEnabled } from "./boardScan/collectorLimits";

/**
 * Display order in the consent; also the full list the app falls back to.
 * Keep in sync with AI_PHOTO_PROVIDER_IDS in
 * artifacts/pinhunt/utils/aiPhotoConsent.ts (no shared lib holds it).
 */
export const AI_PHOTO_PROVIDER_IDS = ["openai", "google_vision", "google_vertex_ai", "pixian"] as const;
export type AiPhotoProviderId = (typeof AI_PHOTO_PROVIDER_IDS)[number];

function visionConfigured(env: NodeJS.ProcessEnv): boolean {
  // Same test as google-vision getClient(): present and parseable.
  const raw = env.GOOGLE_APPLICATION_CREDENTIALS_JSON;
  if (!raw) return false;
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
}

function vertexInUse(env: NodeJS.ProcessEnv): boolean {
  if (!pictureIndexConfigured(env)) return false;
  // Single scans (scanPictureSearchOn) or collector board scans (matchDeps).
  return env.SCAN_PICTURE_SEARCH === "true" || collectorEnabled(env);
}

function pixianInUse(env: NodeJS.ProcessEnv): boolean {
  const testModeBlocked = env.NODE_ENV === "production" && env.PIXIAN_TEST_MODE === "true";
  return !!(env.PIXIAN_API_ID && env.PIXIAN_API_SECRET) && !testModeBlocked;
}

export function activeAiPhotoProviders(env: NodeJS.ProcessEnv = process.env): AiPhotoProviderId[] {
  const on: Record<AiPhotoProviderId, boolean> = {
    openai: !!env.OPENAI_API_KEY,
    google_vision: visionConfigured(env),
    google_vertex_ai: vertexInUse(env),
    pixian: pixianInUse(env),
  };
  return AI_PHOTO_PROVIDER_IDS.filter((id) => on[id]);
}
