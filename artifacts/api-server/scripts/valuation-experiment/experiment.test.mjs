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

  it("plan --fixture prints both totals with no network", () => {
    const r = runCli(["plan", "--fixture"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/250 pins/);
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
    expect(fs.existsSync(path.join(out, "results.jsonl"))).toBe(false);
    fs.rmSync(out, { recursive: true, force: true });
  }, 60_000);

  it("refuses an --out inside the repository", () => {
    const r = runCli(["usage", "--out", path.join(REPO, "valx-out")]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/outside the repository/);
    expect(fs.existsSync(path.join(REPO, "valx-out"))).toBe(false);
  }, 60_000);
});
