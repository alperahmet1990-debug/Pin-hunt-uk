/**
 * Push notification tokens (#34, B-P1-09a).
 *
 * POST   /push/tokens  { token, platform }  Register this device for the signed-in collector.
 * DELETE /push/tokens  { token }            Stop pushes to this device (sign-out, turned off).
 *
 * A token belongs to one device. Registering a token another account had
 * (someone else signed in on this phone before) moves it to the caller, so a
 * phone only ever gets the pushes of whoever is signed in on it now. A
 * collector can only remove their own tokens. Each account keeps at most
 * MAX_DEVICES tokens; the least recently seen go first.
 *
 * Writes use the service role (push_tokens has no client insert/update
 * policy, migration 114); both routes are gated by the caller's session.
 */
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { EXPO_TOKEN_RE } from "../services/push/expo";

const router: IRouter = Router();

export const MAX_DEVICES = 10;
const PLATFORMS = new Set(["ios", "android", "web"]);

interface UserRequest extends Request {
  userId?: string;
}

async function requireUser(req: UserRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
  if (!token) {
    res.status(401).json({ error: "Sign in to get notifications" });
    return;
  }
  try {
    const client = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);
    const { data: { user }, error } = await client.auth.getUser(token);
    if (error || !user) {
      res.status(401).json({ error: "Invalid or expired session" });
      return;
    }
    req.userId = user.id;
    next();
  } catch {
    res.status(401).json({ error: "Authentication failed" });
  }
}

let serviceClient: SupabaseClient | null = null;
function db(): SupabaseClient {
  if (!serviceClient) serviceClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  return serviceClient;
}

function readToken(body: unknown): string | null {
  const t = (body as { token?: unknown } | undefined)?.token;
  return typeof t === "string" && EXPO_TOKEN_RE.test(t.trim()) ? t.trim() : null;
}

router.post("/push/tokens", requireUser, async (req: UserRequest, res: Response) => {
  const token = readToken(req.body);
  const platform = (req.body as { platform?: unknown } | undefined)?.platform;
  if (!token) { res.status(400).json({ error: "A valid Expo push token is required" }); return; }
  if (typeof platform !== "string" || !PLATFORMS.has(platform)) { res.status(400).json({ error: "platform must be ios, android or web" }); return; }
  try {
    const { error } = await db().from("push_tokens").upsert(
      { user_id: req.userId!, token, platform, last_seen_at: new Date().toISOString() },
      { onConflict: "token" },
    );
    if (error) throw new Error(error.message);

    // Keep each account to MAX_DEVICES: drop the least recently seen.
    const { data: mine, error: listError } = await db().from("push_tokens")
      .select("id").eq("user_id", req.userId!).order("last_seen_at", { ascending: false });
    if (!listError && mine && mine.length > MAX_DEVICES) {
      await db().from("push_tokens").delete().in("id", mine.slice(MAX_DEVICES).map((r: { id: string }) => r.id));
    }
    res.json({ registered: true });
  } catch (err) {
    console.error("[push] token registration failed:", err instanceof Error ? err.message : err);
    res.status(500).json({ error: "Couldn't turn on notifications. Please try again." });
  }
});

router.delete("/push/tokens", requireUser, async (req: UserRequest, res: Response) => {
  const token = readToken(req.body);
  if (!token) { res.status(400).json({ error: "A valid Expo push token is required" }); return; }
  try {
    // Only the caller's own token: another account's is left alone.
    const { error } = await db().from("push_tokens").delete().eq("token", token).eq("user_id", req.userId!);
    if (error) throw new Error(error.message);
    res.json({ removed: true });
  } catch (err) {
    console.error("[push] token removal failed:", err instanceof Error ? err.message : err);
    res.status(500).json({ error: "Couldn't turn off notifications. Please try again." });
  }
});

export default router;
