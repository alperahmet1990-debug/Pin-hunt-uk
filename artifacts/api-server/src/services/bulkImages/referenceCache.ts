/**
 * Pin & Pop reference pictures for the bulk matcher's picture check, cached
 * for the server's lifetime (30 min per pin) and retried once.
 *
 * Why: one lookup per photo, under a strict deadline, failed while staging's
 * database was busy (a seller precheck running alongside), and the picture
 * check was then skipped for every photo. Siblings in a seller batch share
 * most candidates, so a cache removes most lookups; a slow lookup gets a
 * second, longer try before the photo is sent to Problems → Retry.
 */
export type ReferenceLookup = (pinhuntIds: string[], timeoutMs: number) => Promise<Map<string, string>>;

const TTL_MS = 30 * 60_000;
const MAX_ENTRIES = 20_000;
export const FIRST_TRY_MS = 5_000;
export const SECOND_TRY_MS = 12_000;

export function createReferenceCache(lookup: ReferenceLookup, opts: { now?: () => number; warn?: (msg: string) => void } = {}) {
  const now = opts.now ?? Date.now;
  const warn = opts.warn ?? ((m: string) => console.warn(m));
  const cache = new Map<string, { url: string | null; at: number }>();

  return async function referenceImages(pinhuntIds: string[]): Promise<Record<string, string>> {
    const t = now();
    const ids = [...new Set(pinhuntIds)].filter(Boolean);
    const missing = ids.filter((id) => {
      const hit = cache.get(id);
      return !hit || t - hit.at > TTL_MS;
    });
    if (missing.length) {
      let found: Map<string, string>;
      try {
        found = await lookup(missing, FIRST_TRY_MS);
      } catch (err) {
        warn(`[bulk-images] reference lookup failed (${err instanceof Error ? err.message : String(err)}); retrying with a longer limit`);
        found = await lookup(missing, SECOND_TRY_MS); // a second failure throws: the photo goes to Problems → Retry
      }
      if (cache.size + missing.length > MAX_ENTRIES) cache.clear();
      for (const id of missing) cache.set(id, { url: found.get(id) ?? null, at: t });
    }
    const out: Record<string, string> = {};
    for (const id of ids) {
      const url = cache.get(id)?.url;
      if (url) out[id] = url;
    }
    return out;
  };
}
