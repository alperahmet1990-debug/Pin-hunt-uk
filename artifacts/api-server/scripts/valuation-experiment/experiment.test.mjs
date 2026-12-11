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
import { insideRepo, parseArgs } from "./experiment.mjs";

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
});
