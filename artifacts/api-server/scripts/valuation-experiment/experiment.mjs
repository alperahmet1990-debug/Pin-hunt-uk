/**
 * Valuation search experiment (#1118): title vs enriched query, 40 vs 200
 * rows, on one fixed pin sample. See README.md in this folder.
 *
 *   node --env-file=.env.staging scripts/valuation-experiment/experiment.mjs sample --out ~/PinHunt-Private/valx
 *   node scripts/valuation-experiment/experiment.mjs plan --sample ~/PinHunt-Private/valx/sample.json
 *   node scripts/valuation-experiment/experiment.mjs plan --fixture
 *   node --env-file=.env.production scripts/valuation-experiment/experiment.mjs usage --out ~/PinHunt-Private/valx
 *   node --env-file=.env.production scripts/valuation-experiment/experiment.mjs run --sample … --out … \
 *        [--derive-40-from-200] --execute --approved-by "<name>" --max-credits <N>
 *   node scripts/valuation-experiment/experiment.mjs analyse --sample … --out … [--validation <filled validation.csv>]
 *
 * Writes nothing to any database: `sample` reads through a client that
 * throws on anything but a select; `run` uses the Soldgraph client with an
 * in-memory budget (hard stop = --max-credits) and writes results only to
 * --out, which must be outside the repository. Keys are never printed.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadMarketRefresh } from "../lib/market-refresh-loader.mjs";
import { REPO_ROOT, assertStagingTarget, assertStagingMarker } from "../lib/staging-guard.mjs";
import { assertProductionTarget, assertNotStagingMarker } from "../lib/production-guard.mjs";
import { soldgraphBalance } from "../lib/provider-balance.mjs";

const ENTRY = fileURLToPath(new URL("../../src/services/market/experiment/cli.ts", import.meta.url));
const SECRETS = [process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.SOLDGRAPH_API_KEY].filter(Boolean);
const redact = (t) => SECRETS.reduce((s, k) => s.split(k).join("[redacted]"), String(t));
const say = (l = "") => console.log(redact(l));
const fail = (msg, code = 1) => {
  console.error(redact(msg));
  process.exit(code);
};

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const o = { command, flags: new Set(), values: {} };
  const valued = new Set(["--out", "--sample", "--seed", "--verify-pins", "--approved-by", "--max-credits", "--production", "--validation", "--concurrency"]);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (valued.has(a)) {
      if (rest[i + 1] === undefined || rest[i + 1].startsWith("--")) throw new Error(`${a} needs a value`);
      o.values[a.slice(2)] = rest[++i];
    } else if (a.startsWith("--")) o.flags.add(a.slice(2));
    else throw new Error(`unexpected argument: ${a}`);
  }
  return o;
}

const expandHome = (p) => (p?.startsWith("~/") ? path.join(process.env.HOME ?? "", p.slice(2)) : p);

/** True when `p` is inside the repository (resolving symlinks of the parts that exist). */
export function insideRepo(p, repoRoot = REPO_ROOT) {
  const real = (x) => {
    let cur = path.resolve(x);
    const tail = [];
    while (!fs.existsSync(cur) && path.dirname(cur) !== cur) {
      tail.unshift(path.basename(cur));
      cur = path.dirname(cur);
    }
    return path.join(fs.realpathSync(cur), ...tail);
  };
  const rel = path.relative(real(repoRoot), real(p));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function outDir(o, { create = true } = {}) {
  const out = expandHome(o.values.out);
  if (!out) fail("--out <private folder outside the repository> is required");
  if (insideRepo(out)) fail("--out must be outside the repository (results hold listing data).");
  if (create) fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  return out;
}

const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2) + "\n", { mode: 0o600 });

function readResults(file) {
  const map = new Map();
  if (!fs.existsSync(file)) return map;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    const prev = map.get(r.key);
    if (!prev || (!prev.ok && r.ok)) map.set(r.key, r);
  }
  return map;
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (err) {
    fail(`${err.message}\nSee scripts/valuation-experiment/README.md.`);
  }
  const core = await loadMarketRefresh(ENTRY);
  const seed = o.values.seed ?? "pinhunt-1118";
  const verifyPins = o.values["verify-pins"] ? Number(o.values["verify-pins"]) : core.DEFAULT_VERIFY_PINS;
  if (!Number.isInteger(verifyPins) || verifyPins < 1 || verifyPins > 100) fail("--verify-pins must be 1–100");

  const loadSample = () => {
    if (o.flags.has("fixture")) return core.fixtureSample();
    const f = expandHome(o.values.sample);
    if (!f) fail("--sample <sample.json> (or --fixture for plan) is required");
    return readJson(f);
  };

  switch (o.command) {
    case "sample": {
      const out = outDir(o);
      const production = o.values.production;
      let target;
      try {
        target = production ? assertProductionTarget(process.env, production) : assertStagingTarget(process.env);
      } catch (err) {
        fail(`[guard] Refusing to run: ${err.message}`);
      }
      const { createClient } = await import("@supabase/supabase-js");
      const raw = createClient(target.url, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
      try {
        if (production) await assertNotStagingMarker(raw);
        else await assertStagingMarker(raw);
      } catch (err) {
        fail(`[guard] Refusing to run: ${err.message}`);
      }
      say(`[guard] verified ${production ? "PRODUCTION (reads only)" : "staging"} project ${target.ref}`);
      const { sample, shortfalls } = await core.buildSample(core.readOnlyDb(raw), { seed, source: production ? "production" : "staging", log: say });
      writeJson(path.join(out, "sample.json"), sample);
      fs.writeFileSync(path.join(out, "sample.csv"), core.toCsv(core.sampleCsvRows(sample)), { mode: 0o600 });
      say(`sample: ${sample.pins.length} pins (US ${sample.pins.filter((p) => p.market === "US").length}, UK ${sample.pins.filter((p) => p.market === "UK").length}) → ${out}/sample.json, sample.csv`);
      for (const s of shortfalls) say(`  short: ${s.stratum} wanted ${s.wanted}, got ${s.got}`);
      return;
    }
    case "plan": {
      const sample = loadSample();
      const full = core.planExperiment(sample.pins, { mode: "full", seed });
      const derived = core.planExperiment(sample.pins, { mode: "derived", seed, verifyPins });
      for (const l of core.formatPlanSummary(full, derived, sample.source)) say(l);
      if (o.values.out) {
        const out = outDir(o);
        writeJson(path.join(out, "plan-full.json"), full);
        writeJson(path.join(out, "plan-derived.json"), derived);
        say(`plans written to ${out}`);
      }
      return;
    }
    case "usage": {
      const out = outDir(o);
      // Soldgraph's /usage costs no request (scripts/lib/provider-balance.mjs).
      const b = await soldgraphBalance({ key: process.env.SOLDGRAPH_API_KEY }).catch(() => ({ error: "request failed" }));
      if (!b.configured && !b.error) fail("SOLDGRAPH_API_KEY is not set");
      const snap = { checkedAt: new Date().toISOString(), ...b };
      delete snap.configured;
      writeJson(path.join(out, "usage.json"), snap);
      say(`usage: ${JSON.stringify(snap)}`);
      say(`available requests: ${core.availableRequests(snap) ?? "unknown"} → ${out}/usage.json (valid for 1 hour)`);
      return;
    }
    case "run": {
      const out = outDir(o);
      const sample = loadSample();
      if (sample.source === "fixture") fail("run needs a real sample (sample.json from the sample command), not --fixture");
      const mode = o.flags.has("derive-40-from-200") ? "derived" : "full";
      const plan = core.planExperiment(sample.pins, { mode, seed, verifyPins });
      const usageFile = path.join(out, "usage.json");
      const usage = fs.existsSync(usageFile) ? readJson(usageFile) : null;
      const maxCredits = o.values["max-credits"] !== undefined && /^\d+$/.test(o.values["max-credits"]) ? Number(o.values["max-credits"]) : null;
      const refusals = core.runGateRefusals({
        execute: o.flags.has("execute"),
        approvedBy: o.values["approved-by"] ?? null,
        maxCredits,
        plannedWorstCase: plan.totals.worstCase,
        usage,
        now: Date.now(),
        apiKeyPresent: Boolean(process.env.SOLDGRAPH_API_KEY),
        outInsideRepo: insideRepo(out),
      });
      say(`plan (${mode}): worst case ${plan.totals.worstCase} requests, expected ≈ ${plan.totals.expected}`);
      if (refusals.length) fail(`run refused, nothing was sent:\n  - ${refusals.join("\n  - ")}`, 2);

      const planFile = path.join(out, "plan.json");
      if (fs.existsSync(planFile) && JSON.stringify(readJson(planFile).calls.map((c) => c.key)) !== JSON.stringify(plan.calls.map((c) => c.key))) {
        fail("plan.json in --out is from a different sample, seed or mode: use a new --out folder", 2);
      }
      writeJson(planFile, plan);
      fs.appendFileSync(path.join(out, "approvals.jsonl"), JSON.stringify({ at: new Date().toISOString(), approvedBy: o.values["approved-by"], maxCredits, mode, worstCase: plan.totals.worstCase }) + "\n", { mode: 0o600 });

      const resultsFile = path.join(out, "results.jsonl");
      const previous = readResults(resultsFile);
      const store = new core.InMemoryUsageStore();
      const now = Date.now();
      for (const m of [core.monthOf(now), core.monthOf(now + 32 * 86_400_000)]) store.setBudget(m, { limitCredits: maxCredits, hardStop: true });
      const observing = core.observingFetch(fetch);
      const silent = { info() {}, warn() {}, error() {} };
      // The run's own client: explicit key and enabled flag, nothing read from or written to SOLDGRAPH_ENABLED.
      const client = core.createSoldgraphClient({
        usageStore: store,
        apiKey: process.env.SOLDGRAPH_API_KEY,
        enabled: true,
        fetch: observing.fetch,
        ratePerMinute: core.MAX_CALLS_PER_MINUTE,
        logger: silent,
      });
      const concurrency = Math.min(core.MAX_CONCURRENCY, Number(o.values.concurrency ?? core.MAX_CONCURRENCY));
      const summary = await core.runExperiment(plan, {
        client,
        now: () => Date.now(),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        record: async (r) => fs.appendFileSync(resultsFile, JSON.stringify(r) + "\n", { mode: 0o600 }),
        observed: observing.observed,
        log: say,
      }, { maxCredits: maxCredits - [...previous.values()].length, concurrency, previous });
      const spent = (await store.getMonthUsage(core.monthOf(now))).credits + (await store.getMonthUsage(core.monthOf(now + 32 * 86_400_000))).credits;
      writeJson(path.join(out, "run-summary.json"), { finishedAt: new Date().toISOString(), mode, ...summary, creditsCountedByClient: spent });
      say(`run: sent ${summary.sent} (ok ${summary.ok}, failed ${summary.failed}), reused ${summary.reused}, credits counted ${spent}${summary.stoppedBy ? `, STOPPED: ${summary.stoppedBy}` : ""}`);
      say(`results → ${resultsFile}. Next: analyse.`);
      if (summary.stoppedBy) process.exitCode = 3;
      return;
    }
    case "analyse": {
      const out = outDir(o, { create: false });
      const sample = loadSample();
      const plan = readJson(path.join(out, "plan.json"));
      const results = readResults(path.join(out, "results.jsonl"));
      const vFile = expandHome(o.values.validation) ?? path.join(out, "validation.csv");
      const judgements = fs.existsSync(vFile) ? core.readJudgements(fs.readFileSync(vFile, "utf8")) : new Map();
      const times = [...results.values()].map((r) => Date.parse(r.startedAt)).filter(Number.isFinite);
      const now = times.length ? Math.max(...times) : Date.now();
      const a = core.analyse(sample.pins, plan, results, { now, seed, judgements });
      const report = core.formatReport(a, { plan, sampleSource: sample.source, generatedAt: new Date().toISOString() });
      fs.writeFileSync(path.join(out, "report.md"), report, { mode: 0o600 });
      const { outcomes, ...rest } = a;
      writeJson(path.join(out, "analysis.json"), { ...rest, pins: outcomes.length });
      const vRows = core.validationSample(a.outcomes, new Map(sample.pins.map((p) => [p.pinhuntId, p])), seed);
      // Never overwrite a sheet the maintainer may be filling in.
      const vOut = path.join(out, "validation.csv");
      if (!fs.existsSync(vOut)) fs.writeFileSync(vOut, core.toCsv(vRows), { mode: 0o600 });
      say(report);
      say(`report → ${out}/report.md; validation sheet → ${vOut} (${judgements.size} judged so far)`);
      return;
    }
    default:
      fail("usage: experiment.mjs sample|plan|usage|run|analyse … (see scripts/valuation-experiment/README.md)");
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("experiment.mjs")) {
  main().catch((err) => fail(`experiment failed: ${err instanceof Error ? err.message : "unknown error"}`));
}
