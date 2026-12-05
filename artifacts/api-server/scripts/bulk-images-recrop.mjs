/**
 * Replace published Bulk Image Matcher photos with re-cleaned, cropped ones
 * (src/services/bulkImages/recrop.ts has the details).
 *
 * --dir is a folder with recrop.json ([{ itemId, file }]) and the cleaned
 * JPEGs it names. Without --apply it only reads and counts. Staging by
 * default (staging guard); --production <ref> targets production through
 * lib/production-guard.mjs, and --apply there also asks for the ref to be
 * typed. --apply against production is the maintainer's.
 *
 *   node --env-file=.env.production scripts/bulk-images-recrop.mjs --production <ref> --dir <folder>
 *   node --env-file=.env.production scripts/bulk-images-recrop.mjs --production <ref> --dir <folder> --apply
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { requireStaging } from "./lib/staging-guard.mjs";
import { confirmWrite, requireProduction } from "./lib/production-guard.mjs";
import { BULK_RECROP_ENTRY, loadMarketRefresh } from "./lib/market-refresh-loader.mjs";

const SECRETS = [process.env.SUPABASE_SERVICE_ROLE_KEY].filter(Boolean);
const redact = (text) => SECRETS.reduce((t, s) => t.split(s).join("[redacted]"), String(text));
const print = (line) => console.log(redact(line));
const fail = (msg) => {
  console.error(redact(msg));
  process.exit(1);
};

const core = await loadMarketRefresh(BULK_RECROP_ENTRY);
let opts;
try {
  opts = core.parseRecropArgs(process.argv.slice(2));
} catch (err) {
  fail(`${err.message}\nUsage: see the header of scripts/bulk-images-recrop.mjs.`);
}
const dir = path.resolve(opts.dir.replace(/^~(?=$|\/)/, os.homedir()));
const readFile = (name) => fs.readFile(path.join(dir, name));

const target = opts.production ? await requireProduction(process.env, opts.production) : await requireStaging();
const { createClient } = await import("@supabase/supabase-js");
const db = createClient(target.url, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const pinRepo = core.createSupabasePinRepository(target.url, process.env.SUPABASE_SERVICE_ROLE_KEY);
const deps = { db, pinRepo, readFile, print };

try {
  if (opts.production && opts.apply) {
    await core.executeRecropCli({ ...opts, apply: false }, deps);
    await confirmWrite(target.ref, "replace the photos above with the cropped ones");
  }
  process.exitCode = await core.executeRecropCli(opts, deps);
} catch (err) {
  fail(`recrop failed: ${err instanceof Error ? err.message : "unknown error"}`);
}
