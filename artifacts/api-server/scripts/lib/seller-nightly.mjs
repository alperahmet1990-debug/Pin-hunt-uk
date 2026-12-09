/**
 * The plan behind scripts/seller-images-nightly.mjs: which seller-images.mjs
 * commands one unattended staging run makes, in what order, and with what
 * budgets. Pure, so it can be tested; the CLI runs the plan.
 *
 * Per seller, cheapest first (scripts/SELLER-IMAGES.md):
 *   variations    only with --variations: multi-variation listings, one eBay
 *                 call each, become one listing per pin. First, so tonight's
 *                 precheck sees the new pins; its calls come out of the
 *                 seller's details budget
 *   precheck      free: catalogue search on staging, no AI/eBay/Pixian; at
 *                 most PRECHECK_LIMIT listings, failed ones retried weekly
 *   details       eBay getItem calls, shared out of one daily budget
 *   store-photos  photo downloads into the private staging archive
 *   drafts        only when --drafts N is given (with --drafts-by): listings
 *                 that match no catalogue pin become pin submissions for the
 *                 maintainer to approve in Admin (nothing enters the catalogue
 *                 until they do); one per listing, so re-runs never repeat one.
 *                 At most --drafts-total (default 100) across all sellers
 *   queue         only when --queue N is given: makes a matcher batch that
 *                 waits for the maintainer's review (nothing is published)
 * Then, once, after every seller:
 *   match         only with --match: bulk-images-process.mjs matches every
 *                 batch with photos waiting (OpenAI, under the daily match
 *                 cap), so batches are ready to review. Never confirms or
 *                 publishes. Runs only with --apply and an OPENAI_API_KEY.
 */

export const DEFAULT_SELLERS = ["qualitypins4u", "dream499pins", "mydpins", "disneypinlocators23"];
/** Pin submissions drafted per seller per night, at most: each one waits for the maintainer's review. */
export const MAX_DRAFTS = 50;
/**
 * Pin submissions drafted in one run across every seller, at most (--drafts-total).
 * Sellers run in turn, so each seller's drafts step gets what the earlier ones left.
 */
export const MAX_DRAFTS_TOTAL = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** seller-images.mjs refuses --max-calls above this per command. */
export const HARD_MAX_CALLS = 1000;
/** Browse calls left untouched for the app, valuation and manual runs. */
export const DEFAULT_RESERVE = 2500;
/**
 * Listings checked per seller per night. New listings arrive in the hundreds,
 * so 1,000 keeps up; the old 10,000 let one night re-search a whole backlog
 * (disk IO warning on staging, 5 Dec 2026).
 */
export const PRECHECK_LIMIT = 1000;
/** A listing whose search failed is tried again after this many days, not every night. */
export const PRECHECK_RETRY_DAYS = 7;

export function parseNightlyArgs(argv) {
  const o = { sellers: DEFAULT_SELLERS, detailsCalls: 2000, reserve: DEFAULT_RESERVE, storeLimit: 500, queueLimit: 0, draftsLimit: 0, draftsTotal: MAX_DRAFTS_TOTAL, draftsBy: null, match: false, variations: false, apply: false, logDir: null };
  const num = (v, name, min, max) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v == null || v.startsWith("--")) throw new Error(`${a} needs a value.`);
      return v;
    };
    if (a === "--apply") o.apply = true;
    else if (a === "--sellers") o.sellers = value().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--details-calls") o.detailsCalls = num(value(), a, 0, 4000);
    else if (a === "--reserve") o.reserve = num(value(), a, 0, 5000);
    else if (a === "--store-limit") o.storeLimit = num(value(), a, 0, 5000);
    else if (a === "--queue") o.queueLimit = num(value(), a, 0, 500);
    else if (a === "--drafts") o.draftsLimit = num(value(), a, 0, MAX_DRAFTS);
    else if (a === "--drafts-by") o.draftsBy = value();
    else if (a === "--drafts-total") o.draftsTotal = num(value(), a, 1, MAX_DRAFTS_TOTAL);
    else if (a === "--match") o.match = true;
    else if (a === "--variations") o.variations = true;
    else if (a === "--log-dir") o.logDir = value();
    else throw new Error(`Unknown option ${a}.`);
  }
  if (!o.sellers.length) throw new Error("--sellers needs at least one seller.");
  if (o.draftsLimit > 0 && !o.draftsBy) throw new Error("--drafts needs --drafts-by <the maintainer's profile id>: drafts are submitted in their name.");
  if (o.draftsBy && !UUID.test(o.draftsBy)) throw new Error("--drafts-by must be a profile id (a UUID).");
  for (const s of o.sellers) if (!/^[a-z0-9._-]{2,64}$/.test(s)) throw new Error(`"${s}" isn't an eBay username.`);
  return o;
}

/**
 * How many getItem calls this run may make in total: the asked budget, cut
 * down so at least `reserve` of today's Browse calls stay unused. With an
 * unknown remaining count it spends nothing.
 */
export function detailsBudget({ asked, remaining, reserve }) {
  if (!Number.isInteger(remaining)) return 0;
  return Math.max(0, Math.min(asked, remaining - reserve));
}

/** Splits the budget across sellers (no seller above HARD_MAX_CALLS). */
export function shareCalls(total, sellers) {
  const each = Math.min(HARD_MAX_CALLS, Math.floor(total / sellers.length));
  return Object.fromEntries(sellers.map((s) => [s, each]));
}

/**
 * The commands, in order. Each is { seller, step, args, ebay }, run through
 * seller-images.mjs unless it names another `script`. `needs` names a
 * setting without which the step is skipped (not failed); `applyOnly` steps
 * are skipped on a dry run, because their script has no dry run.
 */
export function planNightly(o, calls) {
  const steps = [];
  const apply = o.apply ? ["--apply"] : [];
  for (const seller of o.sellers) {
    if (o.variations && calls[seller] > 0) steps.push({ seller, step: "variations", args: ["variations", "--seller", seller, "--max-calls", String(calls[seller]), ...apply], ebay: true });
    steps.push({ seller, step: "precheck", args: ["precheck", "--seller", seller, "--limit", String(PRECHECK_LIMIT), "--retry-after-days", String(PRECHECK_RETRY_DAYS), ...apply], ebay: false });
    if (calls[seller] > 0) steps.push({ seller, step: "details", args: ["details", "--seller", seller, "--max-calls", String(calls[seller]), ...apply], ebay: true });
    if (o.storeLimit > 0) steps.push({ seller, step: "store-photos", args: ["store-photos", "--seller", seller, "--limit", String(o.storeLimit), ...apply], ebay: false });
    // After store-photos: a draft needs the listing's stored photo.
    if (o.draftsLimit > 0) steps.push({ seller, step: "drafts", args: ["drafts", "--seller", seller, "--limit", String(o.draftsLimit), "--submitted-by", o.draftsBy, ...apply], ebay: false });
    if (o.queueLimit > 0) steps.push({ seller, step: "queue", args: ["queue", "--seller", seller, "--limit", String(o.queueLimit), ...apply], ebay: false });
  }
  if (o.match) steps.push({ seller: "all", step: "match", script: "bulk-images-process.mjs", args: [], ebay: false, needs: "OPENAI_API_KEY", applyOnly: true });
  return steps;
}

/**
 * The details step's arguments once the seller's variations step has used
 * some of the same budget: --max-calls is cut to what's left, or null (skip)
 * when nothing is.
 */
export function detailsAfterVariations(step, usedByVariations) {
  if (step.step !== "details" || !usedByVariations) return step.args;
  const i = step.args.indexOf("--max-calls");
  const left = Number(step.args[i + 1]) - usedByVariations;
  if (left <= 0) return null;
  const args = [...step.args];
  args[i + 1] = String(left);
  return args;
}

/**
 * The drafts step's arguments once earlier sellers' drafts have used some of
 * the run's total: --limit is cut to what's left, or null (skip) when nothing is.
 */
export function draftsAfterEarlier(step, draftedSoFar, total) {
  if (step.step !== "drafts") return step.args;
  const i = step.args.indexOf("--limit");
  const left = total - draftedSoFar;
  if (left <= 0) return null;
  if (Number(step.args[i + 1]) <= left) return step.args;
  const args = [...step.args];
  args[i + 1] = String(left);
  return args;
}

/**
 * How many drafts a finished drafts step used: its reported count, or, when
 * its output can't be read, its whole --limit, so the total is never overrun.
 */
export function draftsUsed(args, summary) {
  const n = Number(summary?.drafted);
  return Number.isInteger(n) && n >= 0 ? n : Number(args[args.indexOf("--limit") + 1]) || 0;
}

/** Why a step is skipped this run, or null to run it. */
export function skipReason(step, { apply, env }) {
  if (step.applyOnly && !apply) return "dry run: runs only with --apply";
  if (step.needs && !env[step.needs]) return `${step.needs} is not set`;
  return null;
}

/** The last top-level JSON object a seller-images command printed, or null. */
export function lastJson(output) {
  const text = String(output ?? "");
  for (let end = text.lastIndexOf("}"); end !== -1; end = text.lastIndexOf("}", end - 1)) {
    for (let start = text.lastIndexOf("\n{", end); start !== -1; start = text.lastIndexOf("\n{", start - 1)) {
      try { return JSON.parse(text.slice(start + 1, end + 1)); } catch { /* keep looking */ }
    }
    if (text.startsWith("{")) { try { return JSON.parse(text.slice(0, end + 1)); } catch { /* none */ } }
  }
  return null;
}

/** A command's summary without its listing examples (titles), for logs. */
export function withoutExamples(summary) {
  if (!summary || typeof summary !== "object") return summary ?? null;
  const { examples, ...rest } = summary;
  return rest;
}
