/**
 * Public ISO / For Trade list pages (UX-035, #147; umbrella #73).
 *
 *   GET /u/<username>/iso     a collector's ISO (wanted) list
 *   GET /u/<username>/trade   a collector's For Trade list
 *
 * For people without the app (a link shared in WhatsApp or Facebook). The
 * collector opts in per list in Edit Profile; both lists are off by default.
 *
 * - Data comes only from get_shared_list (migrations 103, 104), which returns
 *   the username and, per pin, pinhunt_id, title, set and image. It is
 *   callable by service_role only, so this rate-limited page is the one way
 *   in. No avatar (its storage path holds the user id), location, bio,
 *   ratings, contact settings or user ids.
 * - Unknown username, an opted-out list, a private profile, a suspended or
 *   under-18-closed owner and a malformed address all answer the same 404,
 *   so the page can't confirm a username.
 * - Plain HTML, no JavaScript. Open Graph tags (up to 4 pin images) for link
 *   previews. noindex. Cached for at most 5 minutes, so turning a list off
 *   takes effect within that time.
 * - Rate limited per client IP, in memory per server process.
 * - Each lookup has a time limit, and results (including "not shared") are
 *   kept in memory for a minute, so repeat visits don't each reach the
 *   database. Turning a list off takes effect within that minute here.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createRateLimiter, type RateLimiter } from "../services/market/price-request/rate-limit";
import { logger } from "../lib/logger";

export const SHARED_LIST_REQUESTS_PER_MINUTE = 30;
/** Seconds a page (or a 404) may be cached; revoking takes effect within this. */
export const SHARED_LIST_CACHE_SECONDS = 300;
/** A 404 is cached for less, so a list shows up soon after it is turned on. */
export const NOT_FOUND_CACHE_SECONDS = 60;
/** How long a lookup result is kept in this process's memory. */
export const LOOKUP_CACHE_MS = 60_000;
/** Most lookup results kept in memory at once. */
export const LOOKUP_CACHE_MAX = 500;
/** A lookup slower than this answers 503 instead of holding the request. */
export const LOOKUP_TIMEOUT_MS = 5_000;
const USERNAME_RE = /^[A-Za-z0-9_.]{3,20}$/;
const LISTS = { iso: "ISO", trade: "For Trade" } as const;
type ListKey = keyof typeof LISTS;

export interface SharedListRow {
  username: string;
  avatar_url: string | null;
  pinhunt_id: string | null;
  title: string | null;
  set_name: string | null;
  image_url: string | null;
}

export interface SharedList {
  username: string;
  pins: Array<{ pinhuntId: string; title: string; setName: string; imageUrl: string | null }>;
}

/** Reads one shared list; null when there is nothing to show (404). */
export type SharedListSource = (username: string, list: ListKey) => Promise<SharedList | null>;

let client: SupabaseClient | null = null;

/** The default source: get_shared_list through the service-role client. */
export const supabaseSharedListSource: SharedListSource = async (username, list) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase is not configured");
  if (!client) client = createClient(url, key, { auth: { persistSession: false } });
  const { data, error } = await client
    .rpc("get_shared_list", { p_username: username, p_list: list })
    .abortSignal(AbortSignal.timeout(LOOKUP_TIMEOUT_MS));
  if (error) throw new Error(error.message);
  return rowsToSharedList((data ?? []) as SharedListRow[]);
};

export function rowsToSharedList(rows: SharedListRow[]): SharedList | null {
  if (rows.length === 0) return null;
  return {
    username: rows[0].username,
    pins: rows
      .filter(r => r.pinhunt_id && r.title)
      .map(r => ({ pinhuntId: r.pinhunt_id!, title: r.title!, setName: r.set_name ?? "", imageUrl: safeImageUrl(r.image_url) })),
  };
}

/** Only https image URLs reach the page. */
export function safeImageUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).protocol === "https:" ? value : null;
  } catch {
    return null;
  }
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * The client IP for rate limiting. Behind Render's proxy the socket address
 * is the proxy's, so use the last X-Forwarded-For entry: the one the nearest
 * proxy added, which the client can't choose (earlier entries can be forged).
 */
export function clientKey(req: Request): string {
  const forwarded = req.headers["x-forwarded-for"];
  const header = Array.isArray(forwarded) ? forwarded.join(",") : forwarded;
  const last = header?.split(",").map(s => s.trim()).filter(Boolean).pop();
  return last || req.socket.remoteAddress || "unknown";
}

const STYLE = `
  :root { color-scheme: light dark; --bg:#FAF6F0; --card:#FFFFFF; --ink:#173F45; --muted:#6B6A7A; --line:#E7E1EE; --accent:#6C6FA0; --on-accent:#FFFFFF; }
  @media (prefers-color-scheme: dark) { :root { --bg:#1B1B2E; --card:#242438; --ink:#F1EEF7; --muted:#A9A7BC; --line:#34344C; --accent:#9EA0D6; --on-accent:#1B1B2E; } }
  * { box-sizing: border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:16px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  main { max-width:720px; margin:0 auto; padding:24px 16px 48px; }
  header { display:flex; align-items:center; gap:12px; margin-bottom:8px; }
  h1 { font-size:22px; margin:0; }
  .sub { color:var(--muted); margin:0 0 20px; }
  ul { list-style:none; padding:0; margin:0; display:grid; grid-template-columns:repeat(auto-fill, minmax(128px, 1fr)); gap:12px; }
  li { background:var(--card); border:1px solid var(--line); border-radius:14px; overflow:hidden; }
  li img, li .ph { display:block; width:100%; aspect-ratio:1; object-fit:contain; background:var(--bg); }
  li .t { padding:8px 10px 2px; font-weight:600; font-size:14px; }
  li .s { padding:0 10px 10px; color:var(--muted); font-size:12px; }
  .cta { display:inline-block; margin-top:24px; padding:12px 18px; border-radius:12px; background:var(--accent); color:var(--on-accent); font-weight:600; text-decoration:none; }
  .empty { padding:24px; background:var(--card); border:1px solid var(--line); border-radius:14px; color:var(--muted); }
  footer { margin-top:24px; color:var(--muted); font-size:12px; }
`;

function page(opts: { title: string; description: string; images: string[]; body: string }): string {
  const og = [
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="PinHunt">`,
    `<meta property="og:title" content="${escapeHtml(opts.title)}">`,
    `<meta property="og:description" content="${escapeHtml(opts.description)}">`,
    ...opts.images.map(src => `<meta property="og:image" content="${escapeHtml(src)}">`),
    `<meta name="twitter:card" content="${opts.images.length ? "summary_large_image" : "summary"}">`,
  ].join("\n    ");
  return `<!DOCTYPE html>
<html lang="en-GB">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex, nofollow">
    <title>${escapeHtml(opts.title)}</title>
    <meta name="description" content="${escapeHtml(opts.description)}">
    ${og}
    <style>${STYLE}</style>
  </head>
  <body>
    <main>
${opts.body}
      <footer>PinHunt: collect and trade Disney pins.</footer>
    </main>
  </body>
</html>`;
}

export function renderSharedList(list: SharedList, which: ListKey): string {
  const name = `@${list.username}`;
  const listName = LISTS[which];
  const title = `${name}'s ${listName} pins`;
  const count = list.pins.length;
  const description = count === 0
    ? `${name} hasn't added any pins to their ${listName} list yet.`
    : `${count} ${count === 1 ? "pin" : "pins"} on ${name}'s ${listName} list on PinHunt.`;
  const items = list.pins.map(p => `        <li>
          ${p.imageUrl
            ? `<img src="${escapeHtml(p.imageUrl)}" alt="${escapeHtml(p.title)}" loading="lazy">`
            : `<div class="ph" role="img" aria-label="No photo yet"></div>`}
          <div class="t">${escapeHtml(p.title)}</div>
          ${p.setName ? `<div class="s">${escapeHtml(p.setName)}</div>` : ""}
        </li>`).join("\n");
  const body = `      <header>
        <h1>${escapeHtml(title)}</h1>
      </header>
      <p class="sub">${escapeHtml(description)}</p>
${count === 0 ? `      <p class="empty">Nothing here yet.</p>` : `      <ul>\n${items}\n      </ul>`}
      <a class="cta" href="pinhunt://">Open in PinHunt</a>`;
  const images = list.pins.map(p => p.imageUrl).filter((u): u is string => Boolean(u)).slice(0, 4);
  return page({ title, description, images, body });
}

export function renderNotFound(): string {
  return page({
    title: "List not found · PinHunt",
    description: "This list isn't shared, or the link is wrong.",
    images: [],
    body: `      <h1>List not found</h1>
      <p class="sub">This list isn't shared, or the link is wrong.</p>
      <a class="cta" href="pinhunt://">Open PinHunt</a>`,
  });
}

function send(res: Response, status: number, html: string, cacheSeconds: number) {
  res
    .status(status)
    .set({
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": cacheSeconds > 0 ? `public, max-age=${cacheSeconds}` : "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "Content-Security-Policy": "default-src 'none'; img-src https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    })
    .send(html);
}

/**
 * Keeps each lookup's result (a list, or null for "not shared") for
 * LOOKUP_CACHE_MS, and runs at most one lookup per key at a time. Failures
 * are not kept. The oldest entry goes first when the cache is full.
 */
export function cachedSource(
  source: SharedListSource,
  ttlMs = LOOKUP_CACHE_MS,
  maxEntries = LOOKUP_CACHE_MAX,
  now: () => number = Date.now,
): SharedListSource {
  const cache = new Map<string, { at: number; value: Promise<SharedList | null> }>();
  return (username, list) => {
    const key = `${list}:${username.toLowerCase()}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.value;
    cache.delete(key);
    const value = source(username, list);
    cache.set(key, { at: now(), value });
    value.catch(() => { if (cache.get(key)?.value === value) cache.delete(key); });
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value as string);
    return value;
  };
}

export function createSharedListRouter(
  source: SharedListSource = cachedSource(supabaseSharedListSource),
  limiter: RateLimiter = createRateLimiter(SHARED_LIST_REQUESTS_PER_MINUTE, 60_000),
): IRouter {
  const router: IRouter = Router();
  router.get("/u/:username/:list", async (req, res) => {
    if (!limiter.take(clientKey(req))) {
      res.set("Retry-After", "60");
      send(res, 429, page({ title: "Too many requests · PinHunt", description: "Please try again in a minute.", images: [], body: `      <h1>Too many requests</h1>\n      <p class="sub">Please try again in a minute.</p>` }), 0);
      return;
    }
    const username = String(req.params.username ?? "");
    const which = String(req.params.list ?? "");
    if (!USERNAME_RE.test(username) || !(which === "iso" || which === "trade")) {
      send(res, 404, renderNotFound(), NOT_FOUND_CACHE_SECONDS);
      return;
    }
    try {
      const list = await source(username, which);
      if (!list) {
        send(res, 404, renderNotFound(), NOT_FOUND_CACHE_SECONDS);
        return;
      }
      send(res, 200, renderSharedList(list, which), SHARED_LIST_CACHE_SECONDS);
    } catch (err) {
      logger.error({ err: err instanceof Error ? err.message : String(err) }, "shared list page failed");
      send(res, 503, page({ title: "PinHunt", description: "This page isn't available right now.", images: [], body: `      <h1>Not available right now</h1>\n      <p class="sub">Please try again later.</p>` }), 0);
    }
  });
  return router;
}

export default createSharedListRouter();
