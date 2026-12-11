/**
 * #1118 decision 2: the crash-safe spend ledger. Simulates a crash between
 * the intent and done entries (a request that never returns, then a fresh
 * process reading the file), torn lines, the cumulative cap and
 * --retry-unconfirmed re-using the recorded Idempotency-Key. No network.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SoldgraphClient, SoldgraphSearchResult } from "../../soldgraph/client";
import { BudgetExceededError } from "../../soldgraph/errors";
import { fixturePin } from "../__fixtures__/load";
import { planExperiment, type SamplePin } from "./core";
import { FileLedger, MemoryLedger, ledgerState, parseLedger, type Ledger } from "./ledger";
import { attemptCredits, runExperiment } from "./runner";

const NOW = Date.UTC(2026, 11, 11, 12);
const DLP: SamplePin = {
  pinhuntId: "PHUK-T", uuid: "", market: "UK", stratum: "paris", tags: ["paris"], searchedBefore: false,
  pin: { ...fixturePin("hatbox"), id: "PHUK-T", title: "Tinker Bell", collection: "Papillon Butterfly Series", origin: "DLP" },
};

const dirs: string[] = [];
const tmpFile = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "valx-ledger-"));
  dirs.push(d);
  return path.join(d, "ledger.jsonl");
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A client whose `hangAt`-th call (1-based) never returns: the process "dies" there. */
function client(hangAt = Infinity) {
  const keys: string[] = [];
  const search = vi.fn(async (_r: string, _p?: unknown, opts?: { idempotencyKey?: string }): Promise<SoldgraphSearchResult<unknown>> => {
    keys.push(opts?.idempotencyKey ?? "");
    if (keys.length === hangAt) return new Promise(() => {});
    return { rows: [{ item_id: String(keys.length), title: "x" }], pages: 1, truncated: false, requestIds: ["r"] };
  });
  return { client: { search } as unknown as SoldgraphClient, keys };
}

function deps(c: SoldgraphClient, ledger: Ledger) {
  let t = NOW;
  let n = 0;
  return { client: c, ledger, newKey: () => `idem-${++n}-${t}`, now: () => (t += 1000), sleep: async (ms: number) => void (t += ms) };
}

const until = async (cond: () => boolean) => {
  for (let i = 0; i < 1000 && !cond(); i++) await new Promise(r => setImmediate(r));
  if (!cond()) throw new Error("timed out");
};

describe("ledger", () => {
  const plan = planExperiment([DLP], { mode: "full", seed: "t" });
  const firstCount = plan.totals.unconditional;

  it("crash between intent and done: the request counts as spent and is not re-sent", async () => {
    const file = tmpFile();
    const a = client(2);
    void runExperiment(plan, deps(a.client, new FileLedger(file)), { maxCredits: 100, concurrency: 1 });
    await until(() => a.keys.length === 2);

    // "Restart": a new process reads only the file.
    const reread = new FileLedger(file);
    expect(reread.state.spent).toBe(2); // 1 done + 1 unconfirmed
    expect(reread.state.unconfirmed.size).toBe(1);
    const [lost] = [...reread.state.unconfirmed.values()];
    expect(lost.idempotencyKey).toBe(a.keys[1]);

    const b = client();
    const s = await runExperiment(plan, deps(b.client, reread), { maxCredits: 100, concurrency: 1 });
    expect(b.keys).toHaveLength(firstCount - 2); // neither the done nor the unconfirmed one again
    expect(s.unconfirmedSkipped).toBe(1);
    expect(s.creditsSpent).toBe(firstCount);
    expect(new FileLedger(file).state.unconfirmed.size).toBe(1);
  });

  it("--retry-unconfirmed re-sends under the same Idempotency-Key without counting a second credit", async () => {
    const file = tmpFile();
    const a = client(2);
    void runExperiment(plan, deps(a.client, new FileLedger(file)), { maxCredits: 100, concurrency: 1 });
    await until(() => a.keys.length === 2);

    const b = client();
    const s = await runExperiment(plan, deps(b.client, new FileLedger(file)), { maxCredits: 100, concurrency: 1, retryUnconfirmed: true });
    expect(b.keys).toContain(a.keys[1]);
    expect(b.keys).toHaveLength(firstCount - 1);
    expect(s.retried).toBe(1);
    const after = new FileLedger(file).state;
    expect(after.unconfirmed.size).toBe(0);
    expect(after.spent).toBe(firstCount);
    expect(after.results.size).toBe(firstCount);
  });

  it("the cap is cumulative across runs on the same ledger", async () => {
    const file = tmpFile();
    const a = client();
    const s1 = await runExperiment(plan, deps(a.client, new FileLedger(file)), { maxCredits: 2, concurrency: 1 });
    expect(a.keys).toHaveLength(2);
    expect(s1.stoppedBy).toBe("cap");
    const b = client();
    const s2 = await runExperiment(plan, deps(b.client, new FileLedger(file)), { maxCredits: 2, concurrency: 1 });
    expect(b.keys).toHaveLength(0);
    expect(s2.stoppedBy).toBe("cap");
    const c = client();
    await runExperiment(plan, deps(c.client, new FileLedger(file)), { maxCredits: 3, concurrency: 1 });
    expect(c.keys).toHaveLength(1);
  });

  it("an unconfirmed intent counts against the cap even when not retried", async () => {
    const l = new MemoryLedger();
    l.intent({ key: plan.calls[0].key, scenarios: ["A"], pinhuntIds: ["PHUK-T"], country: "uk", q: "x", count: null, page: 1, idempotencyKey: "k0" }, NOW);
    const b = client();
    await runExperiment(plan, deps(b.client, l), { maxCredits: 1, concurrency: 1 });
    expect(b.keys).toHaveLength(0);
  });

  it("writes the intent to disk before the request is sent", async () => {
    const file = tmpFile();
    let onDisk = "";
    const search = vi.fn(async () => {
      onDisk = fs.readFileSync(file, "utf8");
      return { rows: [], pages: 1, truncated: false, requestIds: [] };
    });
    await runExperiment(plan, deps({ search } as unknown as SoldgraphClient, new FileLedger(file)), { maxCredits: 1, concurrency: 1 });
    const entries = parseLedger(onDisk);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ type: "intent", page: 1, country: "uk" });
    expect(entries[0]).toHaveProperty("idempotencyKey");
  });

  it("ignores a torn last line and starts the next entry on its own line", () => {
    const file = tmpFile();
    const l = new FileLedger(file);
    l.intent({ key: "k", scenarios: ["A"], pinhuntIds: [], country: "us", q: "q", count: null, page: 1, idempotencyKey: "i1" }, NOW);
    fs.appendFileSync(file, '{"type":"done","key":"k","idemp');
    const again = new FileLedger(file);
    expect(again.state.spent).toBe(1);
    expect(again.state.unconfirmed.has("k")).toBe(true);
    again.intent({ key: "k2", scenarios: ["B"], pinhuntIds: [], country: "us", q: "q", count: 200, page: 1, idempotencyKey: "i2" }, NOW);
    expect(new FileLedger(file).state.spent).toBe(2);
  });

  it("refuses a ledger corrupt before its last line", () => {
    expect(() => parseLedger('{"type":"intent"\n{"type":"intent","key":"k"}\n')).toThrow(/corrupt/);
  });

  it("a failed attempt keeps its credits and can be tried again with a new key", () => {
    const st = ledgerState([
      { type: "intent", at: "", key: "k", scenarios: ["A"], pinhuntIds: [], country: "us", q: "q", count: null, page: 1, idempotencyKey: "i1" },
      { type: "done", at: "", key: "k", idempotencyKey: "i1", credits: 1, result: { ok: false } as never },
    ]);
    expect(st.spent).toBe(1);
    expect(st.results.get("k")?.ok).toBe(false);
    expect(st.unconfirmed.size).toBe(0);
  });

  it("credits for an attempt: the client's count, else 0 only when nothing can have been sent", () => {
    expect(attemptCredits(null, 1)).toBe(1);
    expect(attemptCredits(new Error("x"), 0)).toBe(0);
    expect(attemptCredits(new BudgetExceededError("2026-12", 1, 1), null)).toBe(0);
    expect(attemptCredits(new Error("timeout"), null)).toBe(1);
  });
});
