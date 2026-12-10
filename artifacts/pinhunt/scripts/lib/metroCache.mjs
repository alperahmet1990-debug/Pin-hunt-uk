// A Metro transform cache per set of EXPO_PUBLIC_* values, for the scripts that
// run `expo export` (screenshots, contributor website, Research Review previews).
//
// Metro caches transforms under os.tmpdir()/metro-cache, shared by every
// worktree and export on the machine. Its key covers file contents and the
// babel config, not EXPO_PUBLIC_* values, yet babel-preset-expo inlines those
// values into the transformed code. So an export can silently get the values of
// an earlier export made with other env: the Research Review previews' API base
// "/api" sent the screenshot harness's API calls to the page origin, and the
// contributor website could ship another build's backend settings.

import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Short hash of the EXPO_PUBLIC_* values in `env` (nothing else counts). */
export function metroCacheTag(env) {
  const pub = Object.keys(env).filter(k => k.startsWith('EXPO_PUBLIC_')).sort().map(k => `${k}=${env[k] ?? ''}`).join('\n');
  return createHash('sha256').update(pub).digest('hex').slice(0, 12);
}

/**
 * `env` with TMPDIR pointed at a Metro cache folder used only by exports with
 * these exact EXPO_PUBLIC_* values (created if missing). Pass it to `expo export`.
 */
export function withOwnMetroCache(env, tmpRoot = os.tmpdir()) {
  const dir = path.join(tmpRoot, `pinhunt-metro-${metroCacheTag(env)}`);
  mkdirSync(dir, { recursive: true });
  return { ...env, TMPDIR: dir };
}

/** The exported web JS bundles under `outDir`, joined. */
export function readWebBundle(outDir) {
  const dir = path.join(outDir, '_expo/static/js/web');
  return readdirSync(dir).filter(f => f.endsWith('.js')).map(f => readFileSync(path.join(dir, f), 'utf8')).join('\n');
}

/**
 * Throws unless every { NAME: value } was inlined into the bundle as a string
 * literal. The message names the variables only, never their values.
 */
export function assertInlined(bundle, values) {
  const missing = Object.entries(values).filter(([, v]) => !bundle.includes(JSON.stringify(v))).map(([k]) => k);
  if (missing.length) {
    throw new Error(`The web export did not inline ${missing.join(', ')} (stale Metro cache?). Refusing to use this build.`);
  }
}
