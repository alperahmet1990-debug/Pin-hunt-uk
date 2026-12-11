/**
 * experiment.mjs (#1118): argument parsing, the --out location check, and
 * the CLI end to end for `plan --fixture` (offline) and a refused `run`.
 * No network: plan never calls out, and run refuses before building a client.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { insideRepo, parseArgs, sgScenarioOpts } from "./experiment.mjs";

const SCRIPT = fileURLToPath(new URL("./experiment.mjs", import.meta.url));
const API_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const REPO = fileURLToPath(new URL("../../../../", import.meta.url));

const runCli = (args, env = {}) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: API_ROOT,
    encoding: "utf8",
    env: { PATH: process.env.PATH, HOME: process.env.HOME, SOLDGRAPH_API_KEY: "", ...env },
    timeout: 60_000,
  });

describe("experiment.mjs", () => {
  it("parses commands, flags and values", () => {
    const o = parseArgs(["run", "--sample", "s.json", "--execute", "--max-credits", "700", "--approved-by", "Alex"]);
    expect(o.command).toBe("run");
    expect([...o.flags]).toEqual(["execute"]);
    expect(o.values).toEqual({ sample: "s.json", "max-credits": "700", "approved-by": "Alex" });
    expect(() => parseArgs(["run", "--max-credits"])).toThrow(/needs a value/);
    expect(() => parseArgs(["run", "stray"])).toThrow(/unexpected/);
  });

  it("knows when --out is inside the repository", () => {
    expect(insideRepo(path.join(REPO, "tmp-out"))).toBe(true);
    expect(insideRepo(REPO)).toBe(true);
    expect(insideRepo(path.join(os.tmpdir(), "pinhunt-valx"))).toBe(false);
  });

  it("plan --fixture leads with full mode, then the derive alternative, with no network", () => {
    const r = runCli(["plan", "--fixture"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/250 pins/);
    expect(r.stdout.indexOf("FULL MODE (the default)")).toBeGreaterThan(0);
    expect(r.stdout.indexOf("FULL MODE")).toBeLessThan(r.stdout.indexOf("--derive-40-from-200"));
    expect(r.stdout).toMatch(/full\s+worst case\s+\d+/);
    expect(r.stdout).toMatch(/derived\s+worst case\s+\d+/);
  }, 60_000);

  it("run refuses without the approval flags and sends nothing", () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "valx-test-"));
    const sample = path.join(out, "sample.json");
    // An (empty) real-looking sample: the gate refuses before anything else.
    const fixture = { version: 1, seed: "t", createdAt: new Date().toISOString(), source: "staging", pins: [] };
    fs.writeFileSync(sample, JSON.stringify(fixture));
    const r = runCli(["run", "--sample", sample, "--out", out]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/run refused, nothing was sent/);
    expect(r.stderr).toMatch(/--execute/);
    expect(r.stderr).toMatch(/--approved-by/);
    expect(r.stderr).toMatch(/usage/);
    expect(fs.existsSync(path.join(out, "ledger.jsonl"))).toBe(false);
    fs.rmSync(out, { recursive: true, force: true });
  }, 60_000);

  it("record-usage (default) writes guarded SQL and nothing else", () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "valx-test-"));
    const at = "2026-12-11T12:00:00.000Z";
    const lines = [
      { type: "intent", at, key: "k1", scenarios: ["A"], pinhuntIds: ["PHUK-1"], country: "us", q: "q", count: null, page: 1, idempotencyKey: "11111111-aaaa" },
      { type: "done", at, key: "k1", idempotencyKey: "11111111-aaaa", credits: 1, result: { ok: true } },
      { type: "intent", at, key: "k2", scenarios: ["B"], pinhuntIds: ["PHUK-1"], country: "us", q: "q", count: 200, page: 1, idempotencyKey: "22222222-bbbb" },
    ];
    fs.writeFileSync(path.join(out, "ledger.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const r = runCli(["record-usage", "--out", out]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/2026-12: 2 credits over 2 requests/);
    expect(r.stdout).toMatch(/DRY RUN: nothing written/);
    const sql = fs.readFileSync(path.join(out, "record-usage.production.sql"), "utf8");
    expect(sql).toMatch(/pinhunt-staging-marker/);
    expect(sql).toMatch(/valx-1118:11111111-aaaa:2026-12:2/);
    const w = runCli(["record-usage", "--out", out, "--write"]);
    expect(w.status).toBe(2);
    expect(w.stderr).toMatch(/--approved-by/);
    fs.rmSync(out, { recursive: true, force: true });
  }, 60_000);

  it("refuses an --out inside the repository", () => {
    const r = runCli(["usage", "--out", path.join(REPO, "valx-out")]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/outside the repository/);
    expect(fs.existsSync(path.join(REPO, "valx-out"))).toBe(false);
  }, 60_000);

  it("active-plan defaults to Soldgraph; --provider ebay_browse keeps the Browse plan; no network", () => {
    const sg = runCli(["active-plan", "--fixture"]);
    expect(sg.status).toBe(0);
    expect(sg.stdout).toMatch(/via Soldgraph/);
    expect(sg.stdout).toMatch(/E1 .*E2 .*/s);
    expect(sg.stdout).toMatch(/--uk-sold\): \d+ credits worst case/);
    const browse = runCli(["active-plan", "--fixture", "--provider", "ebay_browse"]);
    expect(browse.status).toBe(0);
    expect(browse.stdout).toMatch(/eBay Browse calls/);
    expect(runCli(["active-plan", "--fixture", "--provider", "nope"]).status).toBe(1);
  }, 60_000);

  it("active-run --provider soldgraph refuses without approval, usage and key, and sends nothing", () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "valx-sg-test-"));
    const sample = path.join(out, "sample.json");
    fs.writeFileSync(sample, JSON.stringify({ version: 1, seed: "t", createdAt: new Date().toISOString(), source: "staging", pins: [] }));
    const r = runCli(["active-run", "--sample", sample, "--out", out]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/active-run refused, nothing was sent/);
    expect(r.stderr).toMatch(/--approved-by/);
    expect(r.stderr).toMatch(/usage/);
    expect(r.stderr).toMatch(/SOLDGRAPH_API_KEY/);
    expect(fs.existsSync(path.join(out, "ledger.jsonl"))).toBe(false);
    fs.rmSync(out, { recursive: true, force: true });
  }, 60_000);

  it("active-calibrate needs --sold and a run in --out, and writes nothing without them", () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "valx-cal-test-"));
    const sample = path.join(out, "sample.json");
    fs.writeFileSync(sample, JSON.stringify({ version: 1, seed: "t", createdAt: new Date().toISOString(), source: "staging", pins: [] }));
    const noSold = runCli(["active-calibrate", "--sample", sample, "--out", out]);
    expect(noSold.status).toBe(1);
    expect(noSold.stderr).toMatch(/--sold/);
    const noRun = runCli(["active-calibrate", "--sample", sample, "--out", out, "--sold", out]);
    expect(noRun.status).toBe(1);
    expect(noRun.stderr).toMatch(/no plan\.json/);
    expect(fs.existsSync(path.join(out, "active-calibration.md"))).toBe(false);
    fs.rmSync(out, { recursive: true, force: true });
  }, 60_000);

  it("preflight lists every readiness check offline, never prints the key, and writes nothing", () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "valx-pf-test-"));
    const sample = path.join(out, "sample.json");
    fs.writeFileSync(sample, JSON.stringify({ version: 1, seed: "t", createdAt: new Date().toISOString(), source: "staging", pins: [] }));
    const before = fs.readdirSync(out).sort();
    const r = runCli(["preflight", "--sample", sample, "--out", out], { SOLDGRAPH_API_KEY: "sg-test-secret-value" });
    expect(r.status).toBe(2);
    for (const check of ["--out folder", "sample", "plan", "plan file", "validation template", "ledger", "usage.json", "SOLDGRAPH_API_KEY", "--max-credits", "sold experiment"]) {
      expect(r.stdout).toContain(` ${check}`);
    }
    expect(r.stdout).toMatch(/SOLDGRAPH_API_KEY: present \(not shown\)/);
    expect(r.stdout + r.stderr).not.toContain("sg-test-secret-value");
    expect(fs.readdirSync(out).sort()).toEqual(before);
    fs.rmSync(out, { recursive: true, force: true });
  }, 60_000);

  it("budget-proposal writes a prepared SQL file only, and refuses without usage", () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "valx-bp-test-"));
    expect(runCli(["budget-proposal", "--out", out]).status).toBe(1);
    fs.writeFileSync(path.join(out, "usage.json"), JSON.stringify({ checkedAt: new Date().toISOString(), remaining: 10, extra_requests: 90 }));
    const r = runCli(["budget-proposal", "--out", out, "--target", "staging"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/PREPARED ONLY/);
    const sql = fs.readFileSync(path.join(out, "budget-proposal.staging.sql"), "utf8");
    expect(sql).toContain("('2026-12', 100)");
    expect(sql).toMatch(/is distinct from 'staging'/);
    fs.rmSync(out, { recursive: true, force: true });
  }, 60_000);
});

describe("--scenarios", () => {
  const core = { SG_ACTIVE_SCENARIOS: ["E1", "E2", "V1", "V2", "U1"] };
  it("defaults to the full set (no scenarios key), and reads a subset", () => {
    expect(sgScenarioOpts(parseArgs(["active-plan"]), core)).toEqual({ ukSold: false });
    expect(sgScenarioOpts(parseArgs(["active-plan", "--scenarios", "v1, V2"]), core)).toEqual({ scenarios: ["V1", "V2"], ukSold: false });
    expect(sgScenarioOpts(parseArgs(["active-plan", "--scenarios", "E1,U1"]), core)).toEqual({ scenarios: ["E1", "U1"], ukSold: true });
  });
});
