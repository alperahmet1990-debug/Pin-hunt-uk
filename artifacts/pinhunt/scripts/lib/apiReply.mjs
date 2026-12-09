// Local API answers for screenshot routes (scripts/screenshots.mjs, "api" key).

import { createHash } from 'node:crypto';

/**
 * Metro's transform cache key ignores EXPO_PUBLIC_* values, but they are inlined
 * into the transformed code. A shared cache can therefore hand an export the
 * values of an earlier export made with other env (the research preview builds
 * use API base "/api", which sends every API call to the page origin, past the
 * stubs). The harness keeps its own cache, one per set of EXPO_PUBLIC_* values.
 */
export function metroCacheTag(env) {
  const pub = Object.keys(env).filter(k => k.startsWith('EXPO_PUBLIC_')).sort().map(k => `${k}=${env[k]}`).join('\n');
  return createHash('sha256').update(pub).digest('hex').slice(0, 12);
}

/** Throws unless the exported bundle inlined this API base (so stubbed routes can answer). */
export function assertApiBaseInlined(bundle, apiBase) {
  if (!bundle.includes(JSON.stringify(apiBase))) {
    throw new Error(`The web export did not inline EXPO_PUBLIC_API_BASE_URL=${apiBase} (stale Metro cache?). API stubs would not be reached.`);
  }
}

/**
 * A route's "api" reply for this request, or null. Keys are path suffixes,
 * optionally prefixed with a method ("POST /price-request"); a method key wins.
 */
export function apiReply(api, method, pathname) {
  if (!api) return null;
  let plain = null;
  for (const [key, reply] of Object.entries(api)) {
    const m = key.match(/^(GET|POST|PUT|PATCH|DELETE)\s+(.+)$/);
    const suffix = m ? m[2] : key;
    if (!pathname.endsWith(suffix)) continue;
    if (m && m[1] === method) return reply;
    if (!m && !plain) plain = reply;
  }
  return plain;
}
