/**
 * One unattended STAGING run of the authorised-seller pipeline, for a
 * scheduled job: precheck → details → store-photos (→ queue) per seller, each
 * through scripts/seller-images.mjs, which keeps every one of its own gates
 * (staging guard, seller permission and eBay clearance checks, call budgets).
 * Nothing is published and nothing reaches production: matches still wait for
 * the maintainer's review in the Bulk Image Matcher.
 *
 *   node --env-file=.env.staging scripts/seller-images-nightly.mjs                       # dry run of every step
 *   node --env-file=.env.staging scripts/seller-images-nightly.mjs --apply               # the nightly run
 *   ... --details-calls 2000 --reserve 2500 --store-limit 500 --queue 100 --sellers a,b   # budgets
 *   ... --drafts 20 --drafts-by <maintainer profile id> [--drafts-total 60]                # new-pin drafts
 *
 * eBay budget: --details-calls (default 2000) is cut so that at least
 * --reserve (default 2500) of today's 5,000 Browse calls stay unused, read
 * from eBay's free rate-limit report first. If that report can't be read, no
 * details calls are made. --queue N (default 0: off) adds up to N photos per
 * seller to a matcher batch for review. --drafts N (default 0: off) turns up
 * to N listings per seller that match no catalogue pin into pin submissions,
 * submitted as --drafts-by, for the maintainer to approve, and at most
 * --drafts-total (default 100) across all sellers in one run. --match then matches every batch
 * with photos waiting (bulk-images-process.mjs: OpenAI, under the daily match
 * cap; never confirms or publishes). It runs only with --apply and is skipped,
 * not failed, without OPENAI_API_KEY. --variations first expands each
 * seller's multi-variation listings into one listing per pin (one eBay call
 * per listing, out of that seller's details budget).
 *
 * Writes a log per step and summary.json into --log-dir (default
 * ~/PinHunt-Private/seller-nightly/<date>). Exits 1 if any step failed.
 * Scheduled as the Render Cron Job `seller-images-nightly-staging`
 * (scripts/MAINTAINER-AUTOMATION.md §2).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { requireStaging } from "./lib/staging-guard.mjs";
import { ebayBrowseQuota } from "./lib/provider-balance.mjs";
import { detailsAfterVariations, detailsBudget, draftsAfterEarlier, draftsUsed, lastJson, parseNightlyArgs, planNightly, shareCalls, skipReason, withoutExamples } from "./lib/seller-nightly.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const API_DIR = path.dirname(HERE);

const opts = (() => {
  try { return parseNightlyArgs(process.argv.slice(2)); } catch (err) { console.error(err.message); process.exit(1); }
})();

// Staging only, checked before anything else (each child checks again).
await requireStaging();

const day = new Date().toISOString().slice(0, 10);
const logDir = path.resolve(opts.logDir ?? path.join(os.homedir(), "PinHunt-Private", "seller-nightly", day));
await fs.mkdir(logDir, { recursive: true });

const quota = await ebayBrowseQuota({ clientId: process.env.EBAY_CLIENT_ID, clientSecret: process.env.EBAY_CLIENT_SECRET }).catch(() => ({ error: "request failed" }));
const browse = quota.resources?.find((r) => r.resource === "buy.browse");
const budget = detailsBudget({ asked: opts.detailsCalls, remaining: browse?.remaining, reserve: opts.reserve });
const calls = shareCalls(budget, opts.sellers);
console.log(`eBay Browse calls left today: ${browse?.remaining ?? "unknown"}; details budget this run: ${budget} (${opts.reserve} kept in reserve).`);

const envFile = process.execArgv.find((a) => a.startsWith("--env-file="));
const results = [];
const variationCalls = {};
let drafted = 0;
for (const step of planNightly(opts, calls)) {
  const afterVariations = detailsAfterVariations(step, variationCalls[step.seller]);
  const args = afterVariations && draftsAfterEarlier({ ...step, args: afterVariations }, drafted, opts.draftsTotal);
  const skipped = !afterVariations ? "the eBay budget went on variations"
    : !args ? `the run's ${opts.draftsTotal} drafts are used`
    : skipReason(step, { apply: opts.apply, env: process.env });
  if (skipped) {
    results.push({ seller: step.seller, step: step.step, ok: true, skipped, seconds: 0, summary: null });
    console.log(`skip   ${step.seller} ${step.step} (${skipped})`);
    continue;
  }
  const started = Date.now();
  const r = spawnSync(process.execPath, [...(envFile ? [envFile] : []), path.join(HERE, step.script ?? "seller-images.mjs"), ...args], {
    cwd: API_DIR,
    encoding: "utf8",
    timeout: 60 * 60 * 1000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ...(step.ebay ? { EBAY_ENVIRONMENT: "production" } : {}) },
  });
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  await fs.writeFile(path.join(logDir, `${step.seller}-${step.step}.log`), output);
  const ok = r.status === 0 && !/^Failed:/m.test(output);
  const parsed = lastJson(output);
  if (step.step === "variations") variationCalls[step.seller] = Number(parsed?.callsUsed) || 0;
  if (step.step === "drafts") drafted += draftsUsed(args, parsed);
  results.push({ seller: step.seller, step: step.step, ok, seconds: Math.round((Date.now() - started) / 1000), summary: parsed });
  console.log(`${ok ? "ok    " : "FAILED"} ${step.seller} ${step.step}`);
}

const failed = results.filter((r) => !r.ok);
const summary = { day, apply: opts.apply, ebayBrowseRemainingBefore: browse?.remaining ?? null, detailsBudget: budget, results, failed: failed.length };
await fs.writeFile(path.join(logDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
// Also to stdout, so a scheduled run's log (e.g. Render) holds the outcome: counts only, no listing examples.
console.log(JSON.stringify({ ...summary, results: results.map(({ summary: s, ...r }) => ({ ...r, summary: withoutExamples(s) })) }));
console.log(`Logs and summary.json in ${logDir}. ${failed.length ? `${failed.length} step(s) failed.` : "All steps ok."}`);
process.exit(failed.length ? 1 : 0);
