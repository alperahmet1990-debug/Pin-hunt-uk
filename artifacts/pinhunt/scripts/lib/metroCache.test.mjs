import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertInlined, metroCacheTag, readWebBundle, withOwnMetroCache } from './metroCache.mjs';

const harness = { EXPO_PUBLIC_API_BASE_URL: 'http://127.0.0.1:9/api', EXPO_PUBLIC_DEMO_MODE: '1', HOME: '/a' };

test('the cache tag follows the EXPO_PUBLIC_* values and nothing else', () => {
  assert.equal(metroCacheTag(harness), metroCacheTag({ ...harness, HOME: '/b', PATH: '/x' }));
  assert.notEqual(metroCacheTag(harness), metroCacheTag({ ...harness, EXPO_PUBLIC_API_BASE_URL: '/api' }));
  assert.notEqual(metroCacheTag(harness), metroCacheTag({ ...harness, EXPO_PUBLIC_DEMO_ADMIN: '1' }));
  assert.match(metroCacheTag(harness), /^[0-9a-f]{12}$/);
});

test('builds with different EXPO_PUBLIC_* values get different cache folders', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'metro-cache-test-'));
  try {
    const a = withOwnMetroCache(harness, root);
    const b = withOwnMetroCache({ ...harness, EXPO_PUBLIC_API_BASE_URL: '/api' }, root);
    assert.notEqual(a.TMPDIR, b.TMPDIR);
    assert.ok(a.TMPDIR.startsWith(root) && existsSync(a.TMPDIR));
    assert.equal(a.HOME, '/a');
    assert.equal(withOwnMetroCache({ ...harness, HOME: '/z' }, root).TMPDIR, a.TMPDIR);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a bundle that inlined other values (stale cache) is refused, naming only the variables', () => {
  const good = 'const t="http://127.0.0.1:9/api";const u="https://abc.supabase.co"';
  assert.doesNotThrow(() => assertInlined(good, { EXPO_PUBLIC_API_BASE_URL: 'http://127.0.0.1:9/api' }));
  assert.throws(() => assertInlined('const t="/api"', { EXPO_PUBLIC_API_BASE_URL: 'http://127.0.0.1:9/api' }), /EXPO_PUBLIC_API_BASE_URL/);
  assert.throws(
    () => assertInlined(good, { EXPO_PUBLIC_API_BASE_URL: 'http://127.0.0.1:9/api', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'secret-ish' }),
    e => /EXPO_PUBLIC_SUPABASE_ANON_KEY/.test(e.message) && !e.message.includes('secret-ish') && !e.message.includes('EXPO_PUBLIC_API_BASE_URL'),
  );
});

test('readWebBundle joins the exported web JS files', () => {
  const out = mkdtempSync(path.join(os.tmpdir(), 'metro-bundle-test-'));
  try {
    const dir = path.join(out, '_expo/static/js/web');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'entry-1.js'), 'const t="/api"');
    writeFileSync(path.join(dir, 'entry-1.js.map'), '{"x":"http://elsewhere"}');
    assert.equal(readWebBundle(out), 'const t="/api"');
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
