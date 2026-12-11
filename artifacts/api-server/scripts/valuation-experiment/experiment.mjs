/**
 * Valuation search experiment (#1118): title vs enriched query, 40 vs 200
 * rows, on one fixed pin sample. See README.md in this folder.
 *
 *   node --env-file=.env.staging scripts/valuation-experiment/experiment.mjs sample --out ~/PinHunt-Private/valx
 *   node scripts/valuation-experiment/experiment.mjs plan --sample ~/PinHunt-Private/valx/sample.json   (full mode)
 *   node --env-file=.env.production scripts/valuation-experiment/experiment.mjs usage --out … --production <ref>
 *   node --env-file=.env.production scripts/valuation-experiment/experiment.mjs run --sample … --out … \
 *        --execute --approved-by "<name>" --max-credits <N> [--retry-unconfirmed] [--derive-40-from-200]
 *   node scripts/valuation-experiment/experiment.mjs analyse --sample … --out …   (writes validation.html)
 *   node scripts/valuation-experiment/experiment.mjs record-usage --out …        (prints guarded SQL)
 *
 * Active-listing experiment via Soldgraph (default --provider soldgraph; README §9):
 *   node scripts/valuation-experiment/experiment.mjs active-plan --sample ~/PinHunt-Private/valx/sample.json [--uk-sold]
 *   node --env-file=.env.production scripts/valuation-experiment/experiment.mjs usage --out ~/PinHunt-Private/valx-sg-active --production <ref>
 *   node --env-file=.env.production scripts/valuation-experiment/experiment.mjs active-run --sample … --out ~/PinHunt-Private/valx-sg-active \
 *        --execute --approved-by "<name>" --max-credits <N> [--uk-sold] [--retry-unconfirmed]
 *   node scripts/valuation-experiment/experiment.mjs active-analyse --sample … --out … --sold ~/PinHunt-Private/valx
 *   node scripts/valuation-experiment/experiment.mjs active-calibrate --sample … --out … --sold ~/PinHunt-Private/valx
 *        (sold ÷ asking per market and source; reports only, the 15% default is not changed)
 *   node scripts/valuation-experiment/experiment.mjs preflight --sample … --out ~/PinHunt-Private/valx-sg-active --sold ~/PinHunt-Private/valx [--max-credits N] [--uk-sold]
 *   node scripts/valuation-experiment/experiment.mjs validation-combine --sold ~/PinHunt-Private/valx --active ~/PinHunt-Private/valx-sg-vinted --out ~/PinHunt-Private/valx-validation
 *        (one page for both sheets: combined.csv + validation.html; earlier judgements carried, duplicates shown once)
 *   node scripts/valuation-experiment/experiment.mjs validation-split --combined <exported csv> --sold … --active …
 *        (writes validation-results.csv and active-validation-results.csv back with the original ids)
 *        (offline readiness list: plan file, sample hash, validation template, ledger, usage.json age, key presence, max-credits)
 *   node scripts/valuation-experiment/experiment.mjs budget-proposal --out … --sold ~/PinHunt-Private/valx [--target production]
 *        (writes budget-proposal.<target>.sql in --out; applies nothing)
 *
 * Active-listing experiment (eBay Browse, free; add --provider ebay_browse; see README §8):
 *   node scripts/valuation-experiment/experiment.mjs active-plan --provider ebay_browse --sample ~/PinHunt-Private/valx/sample.json
 *   node --env-file=.env.production scripts/valuation-experiment/experiment.mjs active-run --sample … --out ~/PinHunt-Private/valx-active \
 *        --execute --approved-by "<name>" --max-calls <N>
 *   node scripts/valuation-experiment/experiment.mjs active-analyse --sample … --out … --sold ~/PinHunt-Private/valx
 *   node scripts/valuation-experiment/experiment.mjs active-purge --out …        (deletes the stored listing data)
 *
 * Writes nothing to any database except `record-usage --write --approved-by
 * … --production <ref>` (one guarded provider_usage row through the server's
 * usage store; the SQL path is preferred). `sample`, `usage` and
 * `reference-images` read through a client that throws on anything but a
 * select; `run` uses the Soldgraph client with an in-memory budget and a
 * crash-safe ledger in --out, which must be outside the repository. Keys are
 * never printed.
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadMarketRefresh } from "../lib/market-refresh-loader.mjs";
import { REPO_ROOT, assertStagingTarget, assertStagingMarker } from "../lib/staging-guard.mjs";
import { assertProductionTarget, assertNotStagingMarker } from "../lib/production-guard.mjs";
import { soldgraphBalance } from "../lib/provider-balance.mjs";

const ENTRY = fileURLToPath(new URL("../../src/services/market/experiment/cli.ts", import.meta.url));
const SECRETS = [process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.SOLDGRAPH_API_KEY, process.env.EBAY_CLIENT_ID, process.env.EBAY_CLIENT_SECRET].filter(Boolean);
const redact = (t) => SECRETS.reduce((s, k) => s.split(k).join("[redacted]"), String(t));
const say = (l = "") => console.log(redact(l));
const fail = (msg, code = 1) => {
  console.error(redact(msg));
  process.exit(code);
};

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const o = { command, flags: new Set(), values: {} };
  const valued = new Set(["--out", "--sample", "--seed", "--verify-pins", "--approved-by", "--max-credits", "--production", "--validation", "--concurrency", "--usd-per-credit", "--target", "--max-calls", "--sold", "--primary", "--daily-share", "--provider", "--months", "--scenarios", "--active", "--combined"]);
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

/** The two experiment folders for validation-combine / validation-split (read; split writes results files there). */
function validationDirs(o) {
  const dirs = {};
  for (const k of ["sold", "active"]) {
    const d = expandHome(o.values[k]);
    if (!d) fail(`--${k} <experiment folder> is required`);
    if (insideRepo(d)) fail(`--${k} must be outside the repository.`);
    dirs[k] = d;
  }
  const files = { sold: path.join(dirs.sold, "validation.csv"), active: path.join(dirs.active, "active-validation.csv") };
  for (const f of Object.values(files)) if (!fs.existsSync(f)) fail(`missing ${f}: run analyse / active-analyse first`);
  const results = { sold: path.join(dirs.sold, "validation-results.csv"), active: path.join(dirs.active, "active-validation-results.csv") };
  return { dirs, files, results };
}
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2) + "\n", { mode: 0o600 });

const LEDGER = "ledger.jsonl";
const ACTIVE_LEDGER = "active-ledger.jsonl";
const SECRET_SALT = ".active-salt";

/** Guarded, read-only Supabase client: --production <ref> (refuses staging) or the staging guard. */
async function connect(o, core) {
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
  say(`[guard] verified ${production ? "PRODUCTION" : "staging"} project ${target.ref}`);
  return { raw, ro: core.readOnlyDb(raw), production: Boolean(production), ref: target.ref };
}

const provider = (o) => {
  const p = o.values.provider ?? "soldgraph";
  if (p !== "soldgraph" && p !== "ebay_browse") fail("--provider must be soldgraph or ebay_browse");
  return p;
};

function saltFor(out) {
  const f = path.join(out, SECRET_SALT);
  if (!fs.existsSync(f)) fs.writeFileSync(f, randomUUID(), { mode: 0o600 });
  return fs.readFileSync(f, "utf8").trim();
}

/** --scenarios E1,E2,V1,V2[,U1]: a subset of the Soldgraph active scenarios (default: all but U1). */
export function sgScenarioOpts(o, core) {
  const raw = o.values.scenarios;
  if (raw === undefined) return { ukSold: o.flags.has("uk-sold") };
  const list = String(raw).split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const bad = list.filter((s) => !core.SG_ACTIVE_SCENARIOS.includes(s));
  if (!list.length || bad.length) fail(`--scenarios must be a comma list of ${core.SG_ACTIVE_SCENARIOS.join(", ")}${bad.length ? ` (not ${bad.join(", ")})` : ""}`, 2);
  const ukSold = o.flags.has("uk-sold") || list.includes("U1");
  return { scenarios: [...new Set(list)], ukSold };
}

/** active-run --provider soldgraph: #1131's gate and credit ledger, Soldgraph active routes. */
async function sgActiveRun(o, core, out, sample, seed) {
  const retryUnconfirmed = o.flags.has("retry-unconfirmed");
  const plan = core.planSoldgraphActive(sample.pins, { seed, ...sgScenarioOpts(o, core) });
  const usageFile = path.join(out, "usage.json");
  const usage = fs.existsSync(usageFile) ? readJson(usageFile) : null;
  const maxCredits = o.values["max-credits"] !== undefined && /^\d+$/.test(o.values["max-credits"]) ? Number(o.values["max-credits"]) : null;
  let ledger;
  try {
    ledger = new core.FileLedger(path.join(out, LEDGER));
  } catch (err) {
    fail(`active-run refused: ${err.message}`, 2);
  }
  const toSend = core.remainingCalls(plan, ledger.state, retryUnconfirmed);
  const newSends = toSend.filter((c) => !(retryUnconfirmed && ledger.state.unconfirmed.has(c.key))).length;
  const refusals = core.runGateRefusals({
    execute: o.flags.has("execute"),
    approvedBy: o.values["approved-by"] ?? null,
    maxCredits,
    plannedWorstCase: plan.totals.worstCase,
    alreadySpent: ledger.state.spent,
    remainingWorstCase: newSends,
    usage,
    now: Date.now(),
    apiKeyPresent: Boolean(process.env.SOLDGRAPH_API_KEY),
    outInsideRepo: insideRepo(out),
    ceiling: core.SG_ACTIVE_CREDIT_CEILING,
  });
  say(`Soldgraph active plan: worst case ${plan.totals.worstCase} credits, expected ≈ ${plan.totals.expected}; ledger ${ledger.state.spent} credits spent, ${ledger.state.unconfirmed.size} unconfirmed; up to ${newSends} new requests`);
  if (refusals.length) fail(`active-run refused, nothing was sent:\n  - ${refusals.join("\n  - ")}`, 2);
  const planFile = path.join(out, "plan.json");
  if (fs.existsSync(planFile) && JSON.stringify(readJson(planFile).calls.map((c) => c.key)) !== JSON.stringify(plan.calls.map((c) => c.key))) {
    fail("plan.json in --out is from a different sample, seed or scenario set: use a new --out folder", 2);
  }
  writeJson(planFile, plan);
  const salt = saltFor(out);
  fs.appendFileSync(path.join(out, "approvals.jsonl"), JSON.stringify({ at: new Date().toISOString(), action: "active-run --provider soldgraph", approvedBy: o.values["approved-by"], maxCredits, worstCase: plan.totals.worstCase, spentBefore: ledger.state.spent, ukSold: plan.ukSold, retryUnconfirmed }) + "\n", { mode: 0o600 });
  const store = new core.InMemoryUsageStore();
  const now = Date.now();
  const clientLimit = Math.max(0, maxCredits - ledger.state.spent) + (retryUnconfirmed ? ledger.state.unconfirmed.size : 0);
  for (const m of [core.monthOf(now), core.monthOf(now + 32 * 86_400_000)]) store.setBudget(m, { limitCredits: clientLimit, hardStop: true });
  const silent = { info() {}, warn() {}, error() {} };
  const client = core.createSoldgraphClient({ usageStore: store, apiKey: process.env.SOLDGRAPH_API_KEY, enabled: true, fetch, ratePerMinute: core.MAX_CALLS_PER_MINUTE, logger: silent });
  const concurrency = Math.min(core.MAX_CONCURRENCY, Number(o.values.concurrency ?? core.MAX_CONCURRENCY));
  const summary = await core.runExperiment(plan, {
    client,
    ledger,
    newKey: () => randomUUID(),
    creditsFor: (key) => {
      const r = store.records.filter((x) => x.idempotencyKey === key).pop();
      return r ? r.credits : null;
    },
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    sanitise: (row) => core.sanitiseSgActiveRow(row, salt),
    log: say,
  }, { maxCredits, concurrency, retryUnconfirmed });
  writeJson(path.join(out, "run-summary.json"), { finishedAt: new Date().toISOString(), provider: "soldgraph", ...summary });
  say(`active-run: sent ${summary.sent} (ok ${summary.ok}, failed ${summary.failed}, retried ${summary.retried}), already done ${summary.reused}; ledger total ${summary.creditsSpent} credits${summary.stoppedBy ? `, STOPPED: ${summary.stoppedBy}` : ""}`);
  say("Next: active-analyse, then budget-proposal.");
  if (summary.stoppedBy) process.exitCode = 3;
}

/** active-analyse --provider soldgraph: per channel through the Browse analysis, compared with #1131's sold truth. */
async function sgActiveAnalyse(o, core, out, sample, seed, { calibrateOnly = false } = {}) {
  const planFile = path.join(out, "plan.json");
  if (!fs.existsSync(planFile)) fail(`no plan.json in ${out}: nothing has been run`);
  const plan = readJson(planFile);
  const results = new core.FileLedger(path.join(out, LEDGER)).state.results;
  const soldDir = o.values.sold ? expandHome(o.values.sold) : null;
  const refFile = [path.join(out, "reference-images.json"), soldDir ? path.join(soldDir, "reference-images.json") : null].find((f) => f && fs.existsSync(f));
  if (refFile) {
    const refs = readJson(refFile);
    for (const p of sample.pins) if (!p.referenceImageUrl && refs[p.pinhuntId]) p.referenceImageUrl = refs[p.pinhuntId];
  }
  let truth = new Map();
  const soldJudgements = new Map();
  if (soldDir && fs.existsSync(path.join(soldDir, "plan.json"))) {
    const vf = [path.join(soldDir, "validation-results.csv"), path.join(soldDir, "validation.csv")].find((f) => fs.existsSync(f));
    if (vf) for (const [k, v] of core.readJudgements(fs.readFileSync(vf, "utf8"))) soldJudgements.set(k, v);
    const soldResults = new core.FileLedger(path.join(soldDir, LEDGER)).state.results;
    const times = [...soldResults.values()].map((r) => Date.parse(r.startedAt)).filter(Number.isFinite);
    truth = core.soldTruth(sample.pins, readJson(path.join(soldDir, "plan.json")), soldResults, { now: times.length ? Math.max(...times) : Date.now(), judgements: soldJudgements });
  } else say("no --sold folder: estimates are not compared with sold values");
  const vOut = path.join(out, "active-validation.csv");
  const vRes = path.join(out, "active-validation-results.csv");
  const judgements = new Map(soldJudgements);
  for (const f of [vOut, vRes]) if (fs.existsSync(f)) for (const [k, v] of core.readJudgements(fs.readFileSync(f, "utf8"))) judgements.set(k, v);
  const ch = core.sgChannelPlans(sample.pins, { seed, scenarios: plan.scenarios });
  const runs = [["ebay", ch.ebay, "eBay active (E1 = L3 title, E2 = L4 enriched + fallback)", "L3"], ["vinted", ch.vintedUk, "Vinted UK (V1, shown as L3)", "L3"], ["vinted", ch.vintedFr, "Vinted FR (V2, shown as L3)", "L3"]];
  const allOutcomes = [];
  const reports = [];
  const bySource = [];
  for (const [channel, chPlan, title, primary] of runs) {
    if (!chPlan) continue;
    const mapped = core.sgResultsForChannel(chPlan, channel, results);
    const a = core.analyseActive(sample.pins, chPlan, mapped, { truth, judgements, primaryScenario: primary });
    reports.push(`# ${title}\n\n` + core.formatActiveReport(a, { plan: chPlan, sampleSource: sample.source, generatedAt: new Date().toISOString(), primary }));
    allOutcomes.push(...a.outcomes);
    bySource.push({ source: channel, outcomes: a.outcomes.filter((x) => x.scenario === primary) });
  }
  // Offer-discount calibration (sold ÷ asking per pin + market); reports only, changes no default.
  const calibration = core.calibrate(core.calibrationPairs(bySource, truth));
  const calibrationMd = core.formatCalibration(calibration);
  fs.writeFileSync(path.join(out, "active-calibration.md"), calibrationMd, { mode: 0o600 });
  writeJson(path.join(out, "active-calibration.json"), calibration);
  if (calibrateOnly) {
    say(calibrationMd);
    say(`calibration → ${out}/active-calibration.md, active-calibration.json (aggregates only; the 15% default is not changed)`);
    return;
  }
  reports.push(calibrationMd);
  // Optional U1: UK sold truth for the US-market pins, then UK asking compared with it.
  if (plan.ukSold && ch.ebay) {
    const usAsUk = sample.pins.filter((p) => p.market === "US").map((p) => ({ ...p, market: "UK" }));
    const u1 = { ...plan, pinPlans: plan.pinPlans.filter((pp) => pp.scenario === "U1").map((pp) => ({ ...pp, scenario: "B" })) };
    const ukTruth = core.soldTruth(usAsUk, u1, results, { now: Date.now(), judgements: soldJudgements });
    const a = core.analyseActive(sample.pins, ch.ebay, core.sgResultsForChannel(ch.ebay, "ebay", results), { truth: ukTruth, judgements, primaryScenario: "L3" });
    reports.push(`# eBay active UK vs UK sold truth for US-market pins (U1: ${ukTruth.size} pins with a UK sold value)\n\n` + core.formatActiveReport(a, { plan: ch.ebay, sampleSource: sample.source, generatedAt: new Date().toISOString(), primary: "L3" }));
  }
  const report = reports.join("\n\n---\n\n");
  fs.writeFileSync(path.join(out, "active-report.md"), report, { mode: 0o600 });
  if (!results.size) {
    say(report);
    say("no Soldgraph results on the ledger yet: validation sheet not drawn (it is drawn once, from real results)");
    return;
  }
  if (!fs.existsSync(vOut)) {
    const rows = core.activeValidationRows(allOutcomes, new Map(sample.pins.map((p) => [p.pinhuntId, p])), seed, { known: new Set(soldJudgements.keys()) });
    fs.writeFileSync(vOut, core.toCsv(rows), { mode: 0o600 });
  }
  const html = core.validationHtml(core.recordsFromRows(core.parseCsv(fs.readFileSync(vOut, "utf8"))), { generatedAt: new Date().toISOString(), listingKind: "active" });
  fs.writeFileSync(path.join(out, "active-validation.html"), html, { mode: 0o600 });
  say(report);
  say(`report → ${out}/active-report.md; validation: open ${out}/active-validation.html, Export CSV, save as ${vRes}`);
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
      const { raw, production } = await connect(o, core);
      const { sample, shortfalls } = await core.buildSample(core.readOnlyDb(raw), { seed, source: production ? "production" : "staging", log: say });
      writeJson(path.join(out, "sample.json"), sample);
      fs.writeFileSync(path.join(out, "sample.csv"), core.toCsv(core.sampleCsvRows(sample)), { mode: 0o600 });
      say(`sample: ${sample.pins.length} pins (US ${sample.pins.filter((p) => p.market === "US").length}, UK ${sample.pins.filter((p) => p.market === "UK").length}) → ${out}/sample.json, sample.csv`);
      for (const s of shortfalls) say(`  short: ${s.stratum} wanted ${s.wanted}, got ${s.got}`);
      return;
    }
    case "reference-images": {
      // For a sample made before reference images were captured: reads them (select only) into --out.
      const out = outDir(o);
      const sample = loadSample();
      const { ro } = await connect(o, core);
      const refs = await core.loadReferenceImages(ro, sample.pins.map((p) => p.uuid));
      const byPinhuntId = Object.fromEntries(sample.pins.filter((p) => refs.has(p.uuid)).map((p) => [p.pinhuntId, refs.get(p.uuid)]));
      writeJson(path.join(out, "reference-images.json"), byPinhuntId);
      say(`reference images: ${Object.keys(byPinhuntId).length} of ${sample.pins.length} pins → ${out}/reference-images.json`);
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
      // The server's own ledger on the same Soldgraph account (selects only).
      if (o.values.production || o.flags.has("staging")) {
        const { ro } = await connect(o, core);
        snap.server = await core.readServerUsage(ro, Date.now());
      } else {
        say("server ledger not read: add --production <ref> to compare with the server's provider_usage / provider_budgets");
      }
      writeJson(path.join(out, "usage.json"), snap);
      const planFile = path.join(out, "plan.json");
      const fullFile = path.join(out, "plan-full.json");
      const planned = fs.existsSync(planFile) ? readJson(planFile) : fs.existsSync(fullFile) ? readJson(fullFile) : null;
      const ledger = new core.FileLedger(path.join(out, LEDGER));
      const remaining = planned ? core.remainingCalls(planned, ledger.state, false).length : null;
      for (const l of core.formatUsage(b.error ? null : snap, snap.server ?? null, remaining)) say(l);
      say(`available requests: ${core.availableRequests(snap) ?? "unknown"}; experiment ledger so far ${ledger.state.spent} credits → ${out}/usage.json (valid for 1 hour)`);
      return;
    }
    case "run": {
      const out = outDir(o);
      const sample = loadSample();
      if (sample.source === "fixture") fail("run needs a real sample (sample.json from the sample command), not --fixture");
      const mode = o.flags.has("derive-40-from-200") ? "derived" : "full";
      const retryUnconfirmed = o.flags.has("retry-unconfirmed");
      const plan = core.planExperiment(sample.pins, { mode, seed, verifyPins });
      const usageFile = path.join(out, "usage.json");
      const usage = fs.existsSync(usageFile) ? readJson(usageFile) : null;
      const maxCredits = o.values["max-credits"] !== undefined && /^\d+$/.test(o.values["max-credits"]) ? Number(o.values["max-credits"]) : null;
      let ledger;
      try {
        ledger = new core.FileLedger(path.join(out, LEDGER));
      } catch (err) {
        fail(`run refused: ${err.message}`, 2);
      }
      const toSend = core.remainingCalls(plan, ledger.state, retryUnconfirmed);
      // Retries of unconfirmed intents re-use a credit already counted.
      const newSends = toSend.filter((c) => !(retryUnconfirmed && ledger.state.unconfirmed.has(c.key))).length;
      const refusals = core.runGateRefusals({
        execute: o.flags.has("execute"),
        approvedBy: o.values["approved-by"] ?? null,
        maxCredits,
        plannedWorstCase: plan.totals.worstCase,
        alreadySpent: ledger.state.spent,
        remainingWorstCase: newSends,
        usage,
        now: Date.now(),
        apiKeyPresent: Boolean(process.env.SOLDGRAPH_API_KEY),
        outInsideRepo: insideRepo(out),
      });
      say(`plan (${mode}): worst case ${plan.totals.worstCase} requests, expected ≈ ${plan.totals.expected}; ledger ${ledger.state.spent} credits spent, ${ledger.state.unconfirmed.size} unconfirmed; up to ${newSends} new requests to send`);
      if (refusals.length) fail(`run refused, nothing was sent:\n  - ${refusals.join("\n  - ")}`, 2);

      const planFile = path.join(out, "plan.json");
      if (fs.existsSync(planFile) && JSON.stringify(readJson(planFile).calls.map((c) => c.key)) !== JSON.stringify(plan.calls.map((c) => c.key))) {
        fail("plan.json in --out is from a different sample, seed or mode: use a new --out folder", 2);
      }
      writeJson(planFile, plan);
      fs.appendFileSync(path.join(out, "approvals.jsonl"), JSON.stringify({ at: new Date().toISOString(), approvedBy: o.values["approved-by"], maxCredits, mode, worstCase: plan.totals.worstCase, spentBefore: ledger.state.spent, retryUnconfirmed }) + "\n", { mode: 0o600 });

      // Defence in depth: the client's own hard stop is what the ledger leaves (plus re-sent unconfirmed ones).
      const store = new core.InMemoryUsageStore();
      const now = Date.now();
      const clientLimit = Math.max(0, maxCredits - ledger.state.spent) + (retryUnconfirmed ? ledger.state.unconfirmed.size : 0);
      for (const m of [core.monthOf(now), core.monthOf(now + 32 * 86_400_000)]) store.setBudget(m, { limitCredits: clientLimit, hardStop: true });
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
        ledger,
        newKey: () => randomUUID(),
        creditsFor: (key) => {
          const r = store.records.filter((x) => x.idempotencyKey === key).pop();
          return r ? r.credits : null;
        },
        now: () => Date.now(),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        observed: observing.observed,
        log: say,
      }, { maxCredits, concurrency, retryUnconfirmed });
      writeJson(path.join(out, "run-summary.json"), { finishedAt: new Date().toISOString(), mode, ...summary });
      say(`run: sent ${summary.sent} (ok ${summary.ok}, failed ${summary.failed}, retried ${summary.retried}), already done ${summary.reused}, unconfirmed left ${summary.unconfirmedSkipped}; ledger total ${summary.creditsSpent} credits${summary.stoppedBy ? `, STOPPED: ${summary.stoppedBy}` : ""}`);
      say(`ledger → ${path.join(out, LEDGER)}. Next: analyse, then record-usage.`);
      if (summary.stoppedBy) process.exitCode = 3;
      return;
    }
    case "analyse": {
      const out = outDir(o, { create: false });
      const sample = loadSample();
      const plan = readJson(path.join(out, "plan.json"));
      const results = new core.FileLedger(path.join(out, LEDGER)).state.results;
      const refFile = path.join(out, "reference-images.json");
      if (fs.existsSync(refFile)) {
        const refs = readJson(refFile);
        for (const p of sample.pins) if (!p.referenceImageUrl && refs[p.pinhuntId]) p.referenceImageUrl = refs[p.pinhuntId];
      }
      const vFile = expandHome(o.values.validation) ?? [path.join(out, "validation-results.csv"), path.join(out, "validation.csv")].find((f) => fs.existsSync(f));
      const judgements = vFile && fs.existsSync(vFile) ? core.readJudgements(fs.readFileSync(vFile, "utf8")) : new Map();
      const usageFile = path.join(out, "usage.json");
      const usd = o.values["usd-per-credit"] !== undefined ? Number(o.values["usd-per-credit"]) : null;
      const rates = core.costRates(fs.existsSync(usageFile) ? readJson(usageFile).plan : null, usd);
      const times = [...results.values()].map((r) => Date.parse(r.startedAt)).filter(Number.isFinite);
      const now = times.length ? Math.max(...times) : Date.now();
      const a = core.analyse(sample.pins, plan, results, { now, seed, judgements });
      const report = core.formatReport(a, { plan, sampleSource: sample.source, generatedAt: new Date().toISOString(), rates });
      fs.writeFileSync(path.join(out, "report.md"), report, { mode: 0o600 });
      const { outcomes, ...rest } = a;
      writeJson(path.join(out, "analysis.json"), { ...rest, pins: outcomes.length });
      // The sheet is drawn once and kept: never redrawn under a maintainer who is judging it.
      const vOut = path.join(out, "validation.csv");
      if (!fs.existsSync(vOut)) {
        const vRows = core.validationSample(a.outcomes, new Map(sample.pins.map((p) => [p.pinhuntId, p])), seed);
        fs.writeFileSync(vOut, core.toCsv(vRows), { mode: 0o600 });
      }
      const html = core.validationHtml(core.recordsFromRows(core.parseCsv(fs.readFileSync(vOut, "utf8"))), { generatedAt: new Date().toISOString() });
      fs.writeFileSync(path.join(out, "validation.html"), html, { mode: 0o600 });
      say(report);
      say(`report → ${out}/report.md`);
      say(`validation: open ${out}/validation.html in a browser (no server), then Export CSV and save it as ${out}/validation-results.csv; ${judgements.size} judged so far`);
      return;
    }
    case "record-usage": {
      const out = outDir(o, { create: false });
      const file = path.join(out, LEDGER);
      if (!fs.existsSync(file)) fail(`no ${LEDGER} in ${out}: nothing has been spent`);
      const rows = core.recordUsageRows(core.parseLedger(fs.readFileSync(file, "utf8")));
      if (!rows.length) fail("the ledger has no spent credits");
      for (const r of rows) say(`  ${r.month}: ${r.credits} credits over ${r.attempts} requests`);
      if (!o.flags.has("write")) {
        const target = o.values.target ?? "production";
        if (target !== "production" && target !== "staging") fail("--target must be production or staging");
        const sql = core.recordUsageSql(rows, target, new Date().toISOString());
        const sqlFile = path.join(out, `record-usage.${target}.sql`);
        fs.writeFileSync(sqlFile, sql, { mode: 0o600 });
        say(sql);
        say(`DRY RUN: nothing written. SQL → ${sqlFile}; paste it into the ${target} SQL editor (its guard stops on any other project).`);
        return;
      }
      const approvedBy = o.values["approved-by"];
      if (!approvedBy || !/^[\p{L}][\p{L} .'-]{1,59}$/u.test(approvedBy.trim())) fail("--write needs --approved-by <name>: the maintainer who approved this write", 2);
      if (!o.values.production) fail("--write needs --production <ref> (it only writes production's ledger; use the SQL for staging)", 2);
      if (rows.length !== 1) fail(`--write records one month only; the ledger spans ${rows.length}. Use the SQL.`, 2);
      const { raw, ro } = await connect(o, core);
      const recorded = await core.alreadyRecorded(ro, rows[0]);
      const store = new core.SupabaseUsageStore(raw, "soldgraph");
      const written = await core.writeRecordedUsage(store, rows, recorded);
      fs.appendFileSync(path.join(out, "approvals.jsonl"), JSON.stringify({ at: new Date().toISOString(), approvedBy, action: "record-usage --write", written }) + "\n", { mode: 0o600 });
      say(written ? `recorded ${written.credits} credits for ${rows[0].month} in production provider_usage (key ${written.idempotencyKey})` : `nothing to add: ${recorded} already recorded`);
      return;
    }
    case "active-plan": {
      const sample = loadSample();
      if (provider(o) === "soldgraph") {
        const plan = core.planSoldgraphActive(sample.pins, { seed, ...sgScenarioOpts(o, core) });
        const withUkSold = o.flags.has("uk-sold") || o.values.scenarios !== undefined ? null : core.planSoldgraphActive(sample.pins, { seed, ukSold: true });
        for (const l of core.formatSgActivePlan(plan, sample.source, { withUkSold })) say(l);
        if (o.values.out) {
          const out = outDir(o);
          writeJson(path.join(out, "plan-preview.json"), plan);
          say(`plan written to ${out}/plan-preview.json (active-run writes plan.json)`);
        }
        return;
      }
      const plan = core.planActive(sample.pins, { seed, ukForAll: !o.flags.has("no-uk-for-all"), fr: !o.flags.has("no-fr") });
      for (const l of core.formatActivePlan(plan, sample.source)) say(l);
      if (o.values.out) {
        const out = outDir(o);
        writeJson(path.join(out, "active-plan.json"), plan);
        say(`plan written to ${out}/active-plan.json`);
      }
      return;
    }
    case "active-run": {
      const out = outDir(o);
      const sample = loadSample();
      if (sample.source === "fixture") fail("active-run needs a real sample (sample.json), not --fixture");
      if (provider(o) === "soldgraph") return sgActiveRun(o, core, out, sample, seed);
      const plan = core.planActive(sample.pins, { seed, ukForAll: !o.flags.has("no-uk-for-all"), fr: !o.flags.has("no-fr") });
      const maxCalls = o.values["max-calls"] !== undefined && /^\d+$/.test(o.values["max-calls"]) ? Number(o.values["max-calls"]) : null;
      const ledger = new core.FileActiveLedger(path.join(out, ACTIVE_LEDGER));
      const toSend = core.remainingActiveCalls(plan, ledger.state).length;
      const refusals = core.activeGateRefusals({
        execute: o.flags.has("execute"),
        approvedBy: o.values["approved-by"] ?? null,
        maxCalls,
        plannedWorstCase: plan.totals.worstCase,
        alreadyCalled: ledger.state.calls,
        remainingWorstCase: toSend,
        credentialsPresent: core.ebayConfigured(),
        sandbox: process.env.EBAY_ENVIRONMENT === "sandbox",
        outInsideRepo: insideRepo(out),
      });
      say(`active plan: worst case ${plan.totals.worstCase} Browse calls; ledger ${ledger.state.calls} calls so far; up to ${toSend} still to send`);
      if (refusals.length) fail(`active-run refused, nothing was sent:\n  - ${refusals.join("\n  - ")}`, 2);
      const planFile = path.join(out, "active-plan.json");
      if (fs.existsSync(planFile) && JSON.stringify(readJson(planFile).calls.map((c) => c.key)) !== JSON.stringify(plan.calls.map((c) => c.key))) {
        fail("active-plan.json in --out is from a different sample, seed or market set: use a new --out folder", 2);
      }
      writeJson(planFile, plan);
      const saltFile = path.join(out, SECRET_SALT);
      if (!fs.existsSync(saltFile)) fs.writeFileSync(saltFile, randomUUID(), { mode: 0o600 });
      const salt = fs.readFileSync(saltFile, "utf8").trim();
      fs.appendFileSync(path.join(out, "approvals.jsonl"), JSON.stringify({ at: new Date().toISOString(), action: "active-run", approvedBy: o.values["approved-by"], maxCalls, worstCase: plan.totals.worstCase, callsBefore: ledger.state.calls }) + "\n", { mode: 0o600 });
      const dailyShare = o.values["daily-share"] ? Math.min(Number(o.values["daily-share"]), core.ACTIVE_DAILY_SHARE) : core.ACTIVE_DAILY_SHARE;
      const summary = await core.runActive(plan, {
        search: (mp, params) => core.searchItemSummariesRaw(mp, params),
        ledger,
        salt,
        now: () => Date.now(),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        log: say,
      }, { maxCalls, dailyShare });
      writeJson(path.join(out, "active-run-summary.json"), { finishedAt: new Date().toISOString(), ...summary });
      say(`active-run: sent ${summary.sent} (ok ${summary.ok}, failed ${summary.failed}), already done ${summary.reused}; ledger total ${summary.calls} calls${summary.stoppedBy ? `, STOPPED: ${summary.stoppedBy} (run again later to resume)` : ""}`);
      if (summary.stoppedBy) process.exitCode = 3;
      return;
    }
    case "active-analyse": {
      const out = outDir(o, { create: false });
      const sample = loadSample();
      if (provider(o) === "soldgraph") return sgActiveAnalyse(o, core, out, sample, seed);
      const plan = readJson(path.join(out, "active-plan.json"));
      const results = new core.FileActiveLedger(path.join(out, ACTIVE_LEDGER)).state.results;
      const refFile = [path.join(out, "reference-images.json"), o.values.sold ? path.join(expandHome(o.values.sold), "reference-images.json") : null].find((f) => f && fs.existsSync(f));
      if (refFile) {
        const refs = readJson(refFile);
        for (const p of sample.pins) if (!p.referenceImageUrl && refs[p.pinhuntId]) p.referenceImageUrl = refs[p.pinhuntId];
      }
      // Sold truth: the Soldgraph experiment folder (read only), minus listings judged wrong there.
      let truth = new Map();
      const soldJudgements = new Map();
      const soldDir = o.values.sold ? expandHome(o.values.sold) : null;
      if (soldDir && fs.existsSync(path.join(soldDir, "plan.json"))) {
        const vf = [path.join(soldDir, "validation-results.csv"), path.join(soldDir, "validation.csv")].find((f) => fs.existsSync(f));
        if (vf) for (const [k, v] of core.readJudgements(fs.readFileSync(vf, "utf8"))) soldJudgements.set(k, v);
        const soldResults = new core.FileLedger(path.join(soldDir, LEDGER)).state.results;
        const times = [...soldResults.values()].map((r) => Date.parse(r.startedAt)).filter(Number.isFinite);
        truth = core.soldTruth(sample.pins, readJson(path.join(soldDir, "plan.json")), soldResults, { now: times.length ? Math.max(...times) : Date.now(), judgements: soldJudgements });
      } else say("no --sold folder: estimates are not compared with sold values");
      const vOut = path.join(out, "active-validation.csv");
      const vRes = path.join(out, "active-validation-results.csv");
      const judgements = new Map(soldJudgements);
      for (const f of [vOut, vRes]) if (fs.existsSync(f)) for (const [k, v] of core.readJudgements(fs.readFileSync(f, "utf8"))) judgements.set(k, v);
      const primary = o.values.primary ?? "L2";
      if (!core.ACTIVE_SCENARIOS.includes(primary)) fail("--primary must be L1, L2, L3 or L4");
      const a = core.analyseActive(sample.pins, plan, results, { truth, judgements, primaryScenario: primary });
      const report = core.formatActiveReport(a, { plan, sampleSource: sample.source, generatedAt: new Date().toISOString(), primary });
      fs.writeFileSync(path.join(out, "active-report.md"), report, { mode: 0o600 });
      const { outcomes, ...rest } = a;
      writeJson(path.join(out, "active-analysis.json"), rest);
      if (!results.size) {
        say(report);
        say("no Browse results on the ledger yet: validation sheet not drawn (it is drawn once, from real results)");
        return;
      }
      if (!fs.existsSync(vOut)) {
        const rows = core.activeValidationRows(outcomes, new Map(sample.pins.map((p) => [p.pinhuntId, p])), seed, { known: new Set(soldJudgements.keys()) });
        fs.writeFileSync(vOut, core.toCsv(rows), { mode: 0o600 });
      }
      const html = core.validationHtml(core.recordsFromRows(core.parseCsv(fs.readFileSync(vOut, "utf8"))), { generatedAt: new Date().toISOString(), listingKind: "active" });
      fs.writeFileSync(path.join(out, "active-validation.html"), html, { mode: 0o600 });
      say(report);
      say(`report → ${out}/active-report.md; validation: open ${out}/active-validation.html, Export CSV, save as ${vRes}`);
      return;
    }
    case "active-calibrate": {
      // Offline: the active run's ledger in --out and the sold experiment in --sold; no network.
      const out = outDir(o, { create: false });
      const sample = loadSample();
      if (provider(o) !== "soldgraph") fail("active-calibrate supports --provider soldgraph only");
      if (!o.values.sold) fail("active-calibrate needs --sold <the sold experiment folder>");
      return sgActiveAnalyse(o, core, out, sample, seed, { calibrateOnly: true });
    }
    case "preflight": {
      // Offline: reads the sample, --out files and usage.json; sends nothing, writes nothing.
      const out = expandHome(o.values.out);
      if (!out) fail("--out <the active run folder> is required");
      const samplePath = expandHome(o.values.sample);
      if (!samplePath) fail("--sample <sample.json> is required");
      const sampleBytes = fs.readFileSync(samplePath);
      const sample = JSON.parse(sampleBytes.toString("utf8"));
      const plan = core.planSoldgraphActive(sample.pins, { seed, ...sgScenarioOpts(o, core) });
      const exists = fs.existsSync(out);
      const planFiles = ["plan-preview.json", "plan.json"].filter((f) => exists && fs.existsSync(path.join(out, f))).map((name) => {
        try {
          return { name, keys: readJson(path.join(out, name)).calls.map((c) => c.key) };
        } catch {
          return { name, keys: null };
        }
      });
      const ledgerFile = path.join(out, LEDGER);
      const ledgerExists = exists && fs.existsSync(ledgerFile);
      // Read-only: parse the ledger text (FileLedger may repair a torn last line, which is a write).
      const state = new core.MemoryLedger(ledgerExists ? core.parseLedger(fs.readFileSync(ledgerFile, "utf8")) : []).state;
      const usageFile = exists && fs.existsSync(path.join(out, "usage.json")) ? path.join(out, "usage.json") : null;
      const soldDir = o.values.sold ? expandHome(o.values.sold) : null;
      const maxCredits = o.values["max-credits"] !== undefined && /^\d+$/.test(o.values["max-credits"]) ? Number(o.values["max-credits"]) : null;
      const r = core.sgPreflight({
        now: Date.now(),
        out: { path: out, exists, insideRepo: insideRepo(out), mode: exists ? fs.statSync(out).mode : null },
        sample: { path: samplePath, sha256: createHash("sha256").update(sampleBytes).digest("hex"), pins: sample.pins.length, source: sample.source },
        plan,
        planFiles,
        ledger: { exists: ledgerExists, spent: state.spent, unconfirmed: state.unconfirmed.size, results: state.results.size, toSend: core.remainingCalls(plan, state, false).length },
        usage: { snapshot: usageFile ? readJson(usageFile) : null, file: usageFile },
        apiKeyPresent: Boolean(process.env.SOLDGRAPH_API_KEY),
        maxCredits,
        sold: soldDir ? {
          path: soldDir,
          plan: fs.existsSync(path.join(soldDir, "plan.json")),
          ledger: fs.existsSync(path.join(soldDir, LEDGER)),
          judgements: fs.existsSync(path.join(soldDir, "validation-results.csv")) ? "validation-results.csv"
            : fs.existsSync(path.join(soldDir, "validation.csv")) ? "validation.csv drawn, not judged yet (no validation-results.csv)" : null,
        } : null,
      });
      for (const l of core.formatPreflight(r)) say(l);
      if (r.checks.some((c) => c.status === "fail")) process.exitCode = 2;
      return;
    }
    case "validation-combine": {
      const { files, results } = validationDirs(o);
      const out = outDir(o);
      fs.chmodSync(out, 0o700);
      const rows = (f) => (fs.existsSync(f) ? core.parseCsv(fs.readFileSync(f, "utf8")) : undefined);
      const { records, stats } = core.combineValidation({ sold: rows(files.sold), active: rows(files.active), soldResults: rows(results.sold), activeResults: rows(results.active) });
      const csvFile = path.join(out, "combined.csv");
      const htmlFile = path.join(out, "validation.html");
      fs.writeFileSync(csvFile, core.toCsv([[...core.MIXED_COLUMNS], ...records.map((r) => core.MIXED_COLUMNS.map((c) => r[c]))]), { mode: 0o600 });
      fs.writeFileSync(htmlFile, core.validationHtml(records, { generatedAt: new Date().toISOString(), listingKind: "mixed" }), { mode: 0o600 });
      for (const f of [csvFile, htmlFile]) fs.chmodSync(f, 0o600);
      say(`combined: ${records.length} items (sold ${stats.sold}: ${stats.accepted.sold} accepted, ${stats.rejected.sold} rejected; active ${stats.active}: ${stats.accepted.active} accepted, ${stats.rejected.active} rejected)`);
      say(`carried judgements: ${stats.carried}; duplicates shown once: ${stats.deduplicated}`);
      say(`missing images: pin ${stats.missingPinImage}, listing ${stats.missingListingImage}, either ${stats.missingEither}`);
      say(`open ${htmlFile}, Export CSV (combined-validation-results.csv), then run validation-split --combined <that file> --sold … --active …`);
      return;
    }
    case "validation-split": {
      const { files, results } = validationDirs(o);
      const combinedFile = expandHome(o.values.combined);
      if (!combinedFile || !fs.existsSync(combinedFile)) fail("--combined <exported combined-validation-results.csv> is required");
      const rows = (f) => (fs.existsSync(f) ? core.parseCsv(fs.readFileSync(f, "utf8")) : undefined);
      const r = core.splitValidation({ combined: rows(combinedFile), sold: rows(files.sold), active: rows(files.active), soldResults: rows(results.sold), activeResults: rows(results.active) });
      fs.writeFileSync(results.sold, core.toCsv(r.soldResults), { mode: 0o600 });
      fs.writeFileSync(results.active, core.toCsv(r.activeResults), { mode: 0o600 });
      for (const f of [results.sold, results.active]) fs.chmodSync(f, 0o600);
      say(`sold: ${r.judged.sold} judged → ${results.sold}`);
      say(`active: ${r.judged.active} judged → ${results.active}`);
      say("next: analyse (--out the sold folder) and active-analyse (--out the active folder) read these unchanged");
      return;
    }
    case "active-purge": {
      // eBay's licence allows only temporary copies of listing data: delete it once the analysis is done.
      const out = outDir(o, { create: false });
      const files = [ACTIVE_LEDGER, "active-validation.csv", "active-validation.html", "active-validation-results.csv"].map((f) => path.join(out, f)).filter((f) => fs.existsSync(f));
      if (!o.flags.has("yes")) {
        for (const f of files) say(`would delete ${f}`);
        say("DRY RUN: add --yes to delete. active-report.md and active-analysis.json (aggregates only) are kept.");
        return;
      }
      for (const f of files) fs.rmSync(f);
      say(`deleted ${files.length} file(s) holding listing data`);
      return;
    }
    case "budget-proposal": {
      // Prepare only: writes one SQL file in --out; nothing is applied.
      const out = outDir(o, { create: false });
      const target = o.values.target ?? "production";
      if (target !== "production" && target !== "staging") fail("--target must be production or staging");
      const soldDir = o.values.sold ? expandHome(o.values.sold) : null;
      const rowsOf = (dir, prefix) => {
        const f = dir && path.join(dir, LEDGER);
        return f && fs.existsSync(f) ? core.recordUsageRows(core.parseLedger(fs.readFileSync(f, "utf8")), prefix) : [];
      };
      const usageFile = path.join(out, "usage.json");
      const usage = fs.existsSync(usageFile) ? readJson(usageFile) : soldDir && fs.existsSync(path.join(soldDir, "usage.json")) ? readJson(path.join(soldDir, "usage.json")) : null;
      if (!usage) fail("no usage.json in --out (or --sold): run `usage` first");
      const ageMin = Math.round((Date.now() - Date.parse(usage.checkedAt)) / 60000);
      if (!(ageMin <= 60)) say(`WARNING: usage.json is ${ageMin} min old; run \`usage\` again before relying on section (c)`);
      const months = o.values.months ? o.values.months.split(",").map((m) => m.trim()) : undefined;
      const entriesOf = (dir) => (dir && fs.existsSync(path.join(dir, LEDGER)) ? core.parseLedger(fs.readFileSync(path.join(dir, LEDGER), "utf8")) : []);
      const spentSinceSnapshot = core.creditsSince(entriesOf(soldDir), usage.checkedAt) + core.creditsSince(entriesOf(out), usage.checkedAt);
      let sql;
      try {
        sql = core.budgetProposalSql({
          target, generatedAt: new Date().toISOString(), usage, months, spentSinceSnapshot,
          soldExperiment: rowsOf(soldDir, core.EXPERIMENT_KEY_PREFIX),
          activeExperiment: rowsOf(out, core.ACTIVE_EXPERIMENT_KEY_PREFIX),
        });
      } catch (err) {
        fail(`budget-proposal refused: ${err.message}`, 2);
      }
      const file = path.join(out, `budget-proposal.${target}.sql`);
      fs.writeFileSync(file, sql, { mode: 0o600 });
      say(sql);
      say(`PREPARED ONLY: nothing applied. SQL → ${file}`);
      return;
    }
    default:
      fail("usage: experiment.mjs sample|plan|usage|run|analyse|record-usage|budget-proposal|reference-images|active-plan|active-run|active-analyse|active-calibrate|active-purge|preflight|validation-combine|validation-split … (see scripts/valuation-experiment/README.md)");
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("experiment.mjs")) {
  main().catch((err) => fail(`experiment failed: ${err instanceof Error ? err.message : "unknown error"}`));
}
