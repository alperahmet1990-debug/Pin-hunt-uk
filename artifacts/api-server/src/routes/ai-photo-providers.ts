/**
 * GET /api/ai-photo-providers (#1174): the AI services a collector's photo can
 * reach on this server, as stable ids, for the app's AI photo consent.
 * Public (asked before sign-in too) and secret-free: ids only.
 */
import { Router, type IRouter } from "express";
import { activeAiPhotoProviders } from "../services/aiPhotoProviders";

const router: IRouter = Router();

router.get("/ai-photo-providers", (_req, res) => {
  res.set("Cache-Control", "public, max-age=300");
  res.json({ providers: activeAiPhotoProviders() });
});

export default router;
