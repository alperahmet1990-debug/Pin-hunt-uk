/**
 * Apply guarded production SQL files in one go. Run by the maintainer only, on
 * their own machine, in a terminal: applying SQL to production is human-only
 * (docs/agents/OPERATING-MODEL.md), and the typed confirmation below can't be
 * given without a terminal.
 *
 *   node --env-file=.env.production scripts/apply-production-sql.mjs --production <ref> 079 095            # dry run
 *   node --env-file=.env.production scripts/apply-production-sql.mjs --production <ref> 079 095 --apply    # applies
 *   ... --file ~/PinHunt-Private/pricing/production-pricing-setup.sql                                      # any other guarded file
 *
 * Before anything is sent:
 *   1. the production guard on the settings (PINHUNT_ENV=production, the ref
 *      typed on the command line equals PRODUCTION_PROJECT_REF, SUPABASE_URL is
 *      that project, the staging ref is set and different);
 *   2. every file must open with its own production guard block, or the run
 *      refuses all of them;
 *   3. a read-only query: the database must say pinhunt_environment() =
 *      'production' and have no staging marker bucket;
 *   4. with --apply, you type the production ref once for the whole list.
 * Then the files run in the order given, through the Supabase Management API.
 * The first failure (a guard that raises, or any SQL error) stops the run:
 * later files are not sent. Then the PostgREST schema cache is reloaded.
 *
 * Needs SUPABASE_ACCESS_TOKEN in the settings file: a Supabase personal
 * access token (Dashboard → Account → Access Tokens). Never printed.
 * See scripts/MAINTAINER-AUTOMATION.md.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertProductionTarget, confirmWrite } from "./lib/production-guard.mjs";
import { ROLLOUT_DIR, applyAll, assertGuarded, checkTarget, parseArgs, resolvePicks, sha256 } from "./lib/production-sql.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export async function main(argv = process.argv.slice(2), env = process.env, { log = (m) => console.log(m), confirm = confirmWrite, fetchImpl = fetch } = {}) {
  const opts = parseArgs(argv);
  // 1. Settings say production, and the typed ref matches. Nothing is sent before this.
  const { ref } = assertProductionTarget(env, opts.production);
  const token = String(env.SUPABASE_ACCESS_TOKEN ?? "").trim();
  if (!token) throw new Error("SUPABASE_ACCESS_TOKEN (a Supabase personal access token) is not set in the settings file.");

  // 2. Every file carries its own production guard.
  const available = await fs.readdir(path.join(REPO_ROOT, ROLLOUT_DIR));
  const names = [...resolvePicks(opts.picks, available), ...opts.files];
  const files = [];
  for (const name of names) {
    const full = path.isAbsolute(name) ? name : path.join(REPO_ROOT, name);
    const sql = await fs.readFile(full, "utf8");
    assertGuarded(name, sql);
    files.push({ name, sql });
  }
  log(`Production project ${ref}. In this order:`);
  for (const f of files) log(`  ${f.name}  (sha256 ${sha256(f.sql).slice(0, 12)}, ${f.sql.length} chars)`);

  // 3. The database itself says production (read-only).
  const deps = { fetch: fetchImpl, token, ref, log };
  await checkTarget(deps);
  log("Database check: pinhunt_environment() = production, no staging marker.");

  if (!opts.apply) {
    log("Dry run: nothing was sent except the read-only check. Add --apply to apply.");
    return { applied: false };
  }

  // 4. One typed confirmation for the whole list, then apply in order.
  await confirm(ref, `apply ${files.length} SQL file(s): ${files.map((f) => path.basename(f.name)).join(", ")}`);
  const result = await applyAll(files, deps);
  log(`Applied ${result.done.length} of ${files.length}.`);
  if (result.failed) {
    log(`Stopped at ${result.failed.name}. Not sent: ${result.notSent.length ? result.notSent.join(", ") : "none"}.`);
    throw new Error("a file failed; see above. Files before it were applied.");
  }
  return { applied: true, ...result };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(`apply-production-sql: ${err.message}`);
    process.exit(1);
  });
}
