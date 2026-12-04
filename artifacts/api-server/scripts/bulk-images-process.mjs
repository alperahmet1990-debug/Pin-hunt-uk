/**
 * Match Bulk Image Matcher batches on STAGING without opening them in Admin.
 * Run by the maintainer, by an agent on staging, or on a schedule. It does the
 * same work as opening a batch (POST /admin/bulk-images/batches/:id/process),
 * with the same daily AI and Pixian caps (BULK_MATCH_DAILY_LIMIT,
 * BULK_AI_DAILY_CALLS, BULK_CLEAN_DAILY_LIMIT): photos go from "uploaded" to
 * a suggested match, ready for review. It never confirms a match and never
 * publishes.
 *
 *   node --env-file=.env.staging scripts/bulk-images-process.mjs                    # every batch with photos waiting
 *   node --env-file=.env.staging scripts/bulk-images-process.mjs --batch <id>[,<id>]
 *   node --env-file=.env.staging scripts/bulk-images-process.mjs --clean            # also clean confirmed photos (Pixian)
 *
 * Staging only (staging guard): production matching stays in the production
 * API, opened by the maintainer. Cost: about 3 OpenAI calls per photo
 * (2 without a reference picture); --clean adds one Pixian call per
 * confirmed photo (staging uses PIXIAN_TEST_MODE, free and watermarked).
 * See scripts/MAINTAINER-AUTOMATION.md.
 */
import { requireStaging } from "./lib/staging-guard.mjs";
import { BULK_PROCESS_ENTRY, loadMarketRefresh } from "./lib/market-refresh-loader.mjs";

const argv = process.argv.slice(2);
const opts = { batchIds: [], stages: ["match"] };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--clean") opts.stages.push("clean");
  else if (a === "--batch") {
    const v = argv[++i];
    if (!v || v.startsWith("--")) { console.error("--batch needs a batch id."); process.exit(1); }
    opts.batchIds.push(...v.split(",").map((s) => s.trim()).filter(Boolean));
  } else { console.error(`Unknown option ${a}.`); process.exit(1); }
}
for (const id of opts.batchIds) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) { console.error(`"${id}" isn't a batch id.`); process.exit(1); }
}

// Staging only: refuses before anything connects.
await requireStaging();

try {
  const { runProcess } = await loadMarketRefresh(BULK_PROCESS_ENTRY);
  const result = await runProcess({ ...opts, log: (m) => console.log(m) });
  for (const s of result.skipped) console.log(`skipped ${s.stage}: ${s.reason}`);
  const sum = (pick) => result.batches.reduce((n, b) => n + pick(b), 0);
  const delta = (status) => sum((b) => (b.after[status] ?? 0) - (b.before[status] ?? 0));
  console.log(JSON.stringify({
    stages: result.stages,
    batches: result.batches.length,
    matched: sum((b) => (b.before.uploaded ?? 0) - (b.after.uploaded ?? 0)),
    // Ready for review: a suggested match, or no match found.
    newSuggested: delta("suggested"),
    newUnmatched: delta("unmatched"),
    newFailed: delta("failed"),
    stillWaiting: sum((b) => b.after.uploaded ?? 0),
  }));
  // The OpenAI client and caches keep handles open; the work is done.
  process.exit(0);
} catch (err) {
  console.error(`bulk-images-process: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
