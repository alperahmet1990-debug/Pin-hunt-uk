/**
 * Contributed pin image moderation (admin only).
 *
 * GET  /admin/pending-pin-images              List images awaiting review,
 *      each with a signed URL for the cleaned photo, one for the raw photo
 *      as taken (admin-only bucket, migration 080) and the pin's Pin & Pop
 *      reference (admin-only, migration 042).
 * GET  /admin/pins/:pinhuntId/pin-and-pop     One pin's Pin & Pop reference,
 *      for an admin's own photo on /contribute-image.
 * POST /admin/pin-images/:id/approve          Promote the cleaned photo into
 *      the public pin-catalogue bucket and set it as the pin's display image.
 *      409 { code: 'has_image' } when a "missing photo" contribution's pin
 *      has gained a photo since; send { replaceExisting: true } to confirm.
 * POST /admin/pin-images/:id/reject           Mark rejected and delete the raw
 *      original (the cleaned private copy is kept for audit).
 *
 * Same Bearer JWT -> profiles.is_admin convention used by admin.ts et al.
 * Write operations use SUPABASE_SERVICE_ROLE_KEY because RLS blocks
 * anonymous writes and cross-bucket storage moves need the Storage API
 * with a service-role key (SQL cannot manipulate storage.objects).
 *
 * Pin & Pop images are only ever returned here, for an admin to look at.
 * They are never sent to OpenAI or any other AI service.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  createSupabasePinRepository,
  createSupabaseUserRepository,
  PinRepositoryError,
} from "@workspace/pin-repository";
import { discardRawOriginal, isOwnRawPath, publishContributedImage, PublishBlockedError } from "../services/contributed-images";

const router: IRouter = Router();

/** A second review of the same photo (another admin, or a double tap) — #916. */
const ALREADY_REVIEWED = { error: "Another review got there first: this photo has already been reviewed.", code: "already_reviewed" };
const isAlreadyReviewed = (err: unknown) => err instanceof PinRepositoryError && err.code === "CONFLICT";

// ─── Admin auth (same convention as admin.ts) ────────────────────────────────

let anonClient: SupabaseClient | null = null;
let adminAuthClient: SupabaseClient | null = null;

function getAnonClient(): SupabaseClient {
  if (!anonClient) {
    anonClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);
  }
  return anonClient;
}
function getAdminAuthClient(): SupabaseClient {
  if (!adminAuthClient) {
    adminAuthClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  }
  return adminAuthClient;
}

interface AdminRequest extends Request {
  adminId?: string;
}

async function requireAdmin(req: AdminRequest, res: Response, next: () => void) {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Missing Authorization header" });
    return;
  }
  try {
    const { data: { user }, error } = await getAnonClient().auth.getUser(auth.slice(7));
    if (error || !user) { res.status(401).json({ error: "Invalid token" }); return; }
    const { data: profile } = await getAdminAuthClient()
      .from("profiles").select("is_admin").eq("id", user.id).single();
    if (!profile?.is_admin) { res.status(403).json({ error: "Admin access required" }); return; }
    req.adminId = user.id;
    next();
  } catch {
    res.status(500).json({ error: "Auth check failed" });
  }
}

function getAdminUserRepository() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set to use admin routes.");
  }
  return createSupabaseUserRepository(url, key);
}

function getWritePinRepository() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set to use admin routes.");
  }
  return createSupabasePinRepository(url, key);
}

/**
 * GET /admin/pending-pin-images
 *
 * curl -H "Authorization: Bearer <token>" https://<domain>/api/admin/pending-pin-images
 */
router.get("/admin/pending-pin-images", requireAdmin, async (_req: Request, res: Response) => {
  try {
    const userRepo = getAdminUserRepository();
    const images = await userRepo.getPendingContributedImages();
    // Admin-only reference — never returned by any collector-facing route.
    const pinAndPop = await userRepo.getPinAndPopReferences([...new Set(images.map((img) => img.pinId))]);
    const withUrls = await Promise.all(
      images.map(async (img) => {
        try {
          return {
            ...img,
            signedUrl: await userRepo.getContributedImageUrl(img.storagePath),
            // Older rows (and a server without migration 080) have none.
            // Only a path inside the uploader's own folder is signed.
            rawSignedUrl: isOwnRawPath(img.rawStoragePath, img.uploadedBy)
              ? await userRepo.getContributedRawImageUrl(img.rawStoragePath).catch(() => null)
              : null,
            pinAndPop: pinAndPop[img.pinId] ?? null,
          };
        } catch (err) {
          // One unreadable row shouldn't take down the whole queue.
          console.error(`[pin-images] skipping pending image ${img.id}:`, err);
          return null;
        }
      }),
    );
    // How many other photos of the same pin are waiting (#916), so a reviewer
    // knows approving this one isn't the only choice.
    const perPin = new Map<string, number>();
    for (const img of images) perPin.set(img.pinId, (perPin.get(img.pinId) ?? 0) + 1);
    res.json({
      images: withUrls
        .filter((img) => img !== null)
        .map((img) => ({ ...img, otherPendingForPin: (perPin.get(img.pinId) ?? 1) - 1 })),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

/**
 * GET /admin/pins/:pinhuntId/pin-and-pop
 *
 * The Pin & Pop reference for one pin, so an admin (the App Creator
 * included) adding a photo on /contribute-image can compare against it
 * before submitting — the same image the review queue shows. Admin-only,
 * like the queue. { pinAndPop: null } when the pin has no Pin & Pop link.
 *
 * curl -H "Authorization: Bearer <token>" https://<domain>/api/admin/pins/PHUK-00000001/pin-and-pop
 */
router.get("/admin/pins/:pinhuntId/pin-and-pop", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { pinhuntId } = req.params as { pinhuntId: string };
    const { data: pin, error } = await getAdminAuthClient()
      .from("pins").select("id").eq("pinhunt_id", pinhuntId).single();
    if (error || !pin?.id) { res.status(404).json({ error: "Pin not found" }); return; }
    const refs = await getAdminUserRepository().getPinAndPopReferences([pin.id as string]);
    res.json({ pinAndPop: refs[pin.id as string] ?? null });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

/**
 * POST /admin/pin-images/:id/approve
 *
 * Publishes the pending photo into the live catalogue — see
 * services/contributed-images.ts (also used for an admin's "publish now").
 *
 * Body: { replaceExisting?: boolean, seenImageUrl?: string | null }.
 * seenImageUrl is the pin's catalogue photo as the reviewer saw it on the
 * card (null for none). A replacement proposal (reason wrong_pin /
 * poor_quality / other) replaces that photo, but only if it is still the
 * pin's current photo; if the pin's photo has changed since, 409 has_image
 * shows the admin the new one first. A "missing photo" contribution for a
 * pin that has gained a photo since also gets 409, unless seenImageUrl names
 * that photo (the admin saw it and confirmed). replaceExisting: true
 * (the admin's "Replace and approve") replaces whatever is there.
 * Admin builds from before seenImageUrl existed don't send it; their
 * replacement proposals replace as they always did.
 *
 * curl -X POST -H "Authorization: Bearer <token>" \
 *   https://<domain>/api/admin/pin-images/<id>/approve
 */
router.post("/admin/pin-images/:id/approve", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const { id } = req.params as { id: string };
    const userRepo = getAdminUserRepository();

    const image = await userRepo.getContributedImage(id);
    if (!image) { res.status(404).json({ error: "Contributed image not found" }); return; }
    if (image.status !== "pending") {
      res.status(409).json({ ...ALREADY_REVIEWED, status: image.status });
      return;
    }
    if (!image.uploadedBy) {
      res.status(400).json({ error: "Only collector-contributed photos can be approved." });
      return;
    }

    const body = (req.body ?? {}) as { replaceExisting?: unknown; seenImageUrl?: unknown };
    const isReplacementProposal = !!image.proposalReason && image.proposalReason !== "missing";
    const sentSeen = Object.prototype.hasOwnProperty.call(body, "seenImageUrl");
    const seen = typeof body.seenImageUrl === "string" ? body.seenImageUrl : undefined;
    const published = await publishContributedImage(image, req.adminId!, {
      serviceClient: getAdminAuthClient(),
      userRepo,
      pinRepo: getWritePinRepository(),
    }, {
      // Older admin builds (no seenImageUrl): replacement proposals replace, as before.
      replaceExisting: body.replaceExisting === true || (isReplacementProposal && !sentSeen),
      // Newer builds: replace only the photo the reviewer actually saw. This
      // holds for "missing photo" contributions too: once the admin has seen
      // the pin's new photo and confirmed in the card, the app sends that URL
      // back as seenImageUrl. Ignoring it here left them in a 409 loop.
      replaceIfCurrentIs: seen,
    });
    res.json({ image: published });
  } catch (err) {
    if (err instanceof PublishBlockedError) {
      res.status(err.code === "has_image" ? 409 : 400)
        .json({ error: err.message, code: err.code, existingImageUrl: err.existingImageUrl ?? null });
      return;
    }
    if (isAlreadyReviewed(err)) { res.status(409).json(ALREADY_REVIEWED); return; }
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

/**
 * POST /admin/pin-images/:id/reject
 *
 * Body: { reviewerNotes?: string }
 *
 * curl -X POST -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
 *   -d '{"reviewerNotes":"Wrong pin"}' https://<domain>/api/admin/pin-images/<id>/reject
 */
router.post("/admin/pin-images/:id/reject", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const { id } = req.params as { id: string };
    const { reviewerNotes } = req.body as { reviewerNotes?: string };

    const userRepo = getAdminUserRepository();
    const image = await userRepo.getContributedImage(id);
    if (!image) { res.status(404).json({ error: "Contributed image not found" }); return; }
    if (image.status !== "pending") {
      res.status(409).json({ ...ALREADY_REVIEWED, status: image.status });
      return;
    }

    let reviewed;
    try {
      reviewed = await userRepo.markContributedImageReviewed(id, req.adminId!, {
        action: "reject",
        reviewerNotes,
      });
    } catch (err) {
      if (isAlreadyReviewed(err)) { res.status(409).json(ALREADY_REVIEWED); return; }
      throw err;
    }
    // The raw original was only for the review (migration 080).
    await discardRawOriginal(image, getAdminAuthClient());
    res.json({ image: reviewed });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: msg });
  }
});

export default router;
