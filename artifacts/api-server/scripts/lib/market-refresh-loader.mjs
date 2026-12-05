/**
 * Loads the market refresh code (src/services/market/refresh/cli.ts) for the
 * maintainer scripts market-refresh.mjs and market-usage.mjs (#409), and the
 * marketplace leads code (src/services/market/leads/cli.ts) for
 * marketplace-leads.mjs (#415), and the price batch code
 * (src/services/market/price-request/batch-cli.ts) for market-price-batch.mjs.
 *
 * The service code is TypeScript with extensionless imports, so Node can't
 * import it directly. This bundles it with esbuild (already a dev dependency
 * of the API server) into node_modules/.cache, then imports the bundle:
 *   - workspace packages (@workspace/*) and source files are bundled;
 *   - every other package (@supabase/supabase-js) stays external and is
 *     resolved from artifacts/api-server/node_modules, unless the API server
 *     can't resolve it (a workspace library's own dependency): that's bundled;
 *   - the server logger is swapped for a silent one, so nothing the client
 *     or eBay helpers log reaches the terminal.
 * Bundling makes no network call and connects to nothing.
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const API_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ENTRY = path.join(API_ROOT, "src/services/market/refresh/cli.ts");
export const LEADS_ENTRY = path.join(API_ROOT, "src/services/market/leads/cli.ts");
export const BATCH_ENTRY = path.join(API_ROOT, "src/services/market/price-request/batch-cli.ts");
/** The Bulk Image Matcher's processing (bulk-images-process.mjs). */
export const BULK_PROCESS_ENTRY = path.join(API_ROOT, "src/services/bulkImages/cli.ts");
export const REMATCH_ENTRY = path.join(API_ROOT, "src/services/market/refresh/rematch.ts");
/** Clean and publish confirmed matcher photos without the API (bulk-images-publish.mjs). */
export const BULK_PUBLISH_ENTRY = path.join(API_ROOT, "src/services/bulkImages/publishCli.ts");
/** Replace published matcher photos with re-cleaned, cropped ones (bulk-images-recrop.mjs). */
export const BULK_RECROP_ENTRY = path.join(API_ROOT, "src/services/bulkImages/recrop.ts");
const CACHE_DIR = path.join(API_ROOT, "node_modules/.cache/pinhunt-market-refresh");

const SILENT_LOGGER = `
const noop = () => {};
const make = () => ({ trace: noop, debug: noop, info: noop, warn: noop, error: noop, fatal: noop, child: make, level: "silent" });
export const logger = make();
`;

/** "@scope/pkg/sub" → "@scope/pkg"; "pkg/sub" → "pkg". */
export const packageName = (spec) => spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");

/**
 * True when the API server can resolve the package itself (it's in
 * artifacts/api-server/node_modules), so it can stay external. A package only a
 * workspace library depends on (e.g. openai, p-limit via
 * @workspace/integrations-openai-ai-server) isn't, so it's bundled instead.
 */
export function resolvableFromApi(spec, exists = fsSync.existsSync) {
  return exists(path.join(API_ROOT, "node_modules", packageName(spec), "package.json"));
}

/** esbuild plugin: bundle workspace code, keep other packages external, silence the logger. */
export const marketRefreshPlugin = {
  name: "pinhunt-market-refresh",
  setup(build) {
    build.onResolve({ filter: /(^|\/)lib\/logger$/ }, (args) =>
      args.importer.startsWith(path.join(API_ROOT, "src")) ? { path: "silent-logger", namespace: "pinhunt-stub" } : undefined);
    build.onLoad({ filter: /.*/, namespace: "pinhunt-stub" }, () => ({ contents: SILENT_LOGGER, loader: "js" }));
    build.onResolve({ filter: /^[^./]/ }, (args) =>
      args.path.startsWith("@workspace/") || args.path.startsWith("node:") || !resolvableFromApi(args.path) ? undefined : { path: args.path, external: true });
  },
};

/** Bundles the entry to a string (exported for the test). */
export async function bundleMarketRefresh(entry = ENTRY) {
  const { build } = await import("esbuild");
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
    target: "node22",
    logLevel: "silent",
    plugins: [marketRefreshPlugin],
  });
  return result.outputFiles[0].text;
}

/** Bundles and imports the refresh module (or another entry, such as LEADS_ENTRY). */
export async function loadMarketRefresh(entry = ENTRY) {
  const code = await bundleMarketRefresh(entry);
  const hash = crypto.createHash("sha256").update(code).digest("hex").slice(0, 16);
  await fs.mkdir(CACHE_DIR, { recursive: true });
  const file = path.join(CACHE_DIR, `${path.basename(path.dirname(entry))}-cli-${hash}.mjs`);
  await fs.writeFile(file, code);
  return import(pathToFileURL(file).href);
}
