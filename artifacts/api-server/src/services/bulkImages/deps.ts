/**
 * The Bulk Image Matcher's pipeline wiring (match + clean), shared by the
 * admin API route (routes/bulk-images.ts) and the staging command
 * (services/bulkImages/cli.ts, scripts/bulk-images-process.mjs), so both run
 * exactly the same matching.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getOpenAIClient } from "@workspace/integrations-openai-ai-server";
import type { PinRepository } from "@workspace/pin-repository";
import { normalizePinPhoto } from "../pixian";
import { matchPhoto } from "./match";
import type { PipelineDeps } from "./pipeline";
import { pinAndPopReferenceImagesOrThrow } from "../scanReferenceImages";
import { createReferenceCache } from "./referenceCache";
import { withBulkServiceTier } from "./serviceTier";
import { lookalikePins } from "../pictureIndex/search";
import { pictureIndexConfigured } from "../pictureIndex/vertex";

/**
 * The matcher's model. gpt-6-luna since 10 Dec 2026: about half the price of
 * gpt-5.6-luna per token. It no longer follows OPENAI_SCAN_MODEL, so phone
 * scans keep their own model. To go back: OPENAI_BULK_MATCH_MODEL=gpt-5.6-luna.
 */
export const BULK_MATCH_DEFAULT_MODEL = "gpt-6-luna";
export const SCAN_MODEL = () => process.env.OPENAI_BULK_MATCH_MODEL?.trim() || BULK_MATCH_DEFAULT_MODEL;

/** Reference pictures for the picture check: cached across photos, one longer retry (referenceCache.ts). */
const referenceImagesCached = createReferenceCache((ids, ms) => pinAndPopReferenceImagesOrThrow(ids, undefined, ms));

export function createPipelineDeps({ db, repository }: { db: SupabaseClient; repository: PinRepository }): PipelineDeps {
  return {
    db,
    match: (photo, ctx) => matchPhoto(photo, {
      ...(ctx?.sets?.length ? { sets: ctx.sets } : {}),
      ...(ctx?.original ? { original: ctx.original } : {}),
      ...(ctx?.hint ? { hint: ctx.hint } : {}),
      // OpenAI's cheaper "flex" lane, with a fallback to the normal one (serviceTier.ts).
      openai: withBulkServiceTier(getOpenAIClient()),
      model: SCAN_MODEL(),
      repository,
      // Pin & Pop reference images for the picture check, as board scanning gets them (5 s limit).
      referenceImages: referenceImagesCached,
      // The picture index (migration 085), when switched on: pins that look like the photo.
      ...(pictureIndexConfigured() ? { pictureSearch: lookalikePins } : {}),
    }),
    clean: (photo) => normalizePinPhoto(photo, "image/jpeg"),
  };
}
