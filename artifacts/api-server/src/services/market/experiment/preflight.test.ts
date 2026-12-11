/** Preflight for the Soldgraph active run: pure checks on fixtures; the key is never shown. */
import { describe, expect, it } from "vitest";
import { fixtureSample } from "./fixture";
import { planSoldgraphActive } from "./sg-active";
import { formatPreflight, sgPreflight, validationTemplateCheck, type PreflightInput } from "./preflight";

const NOW = Date.UTC(2026, 11, 11, 12);
const sample = fixtureSample();
const plan = planSoldgraphActive(sample.pins, { seed: "t" });
const keys = plan.calls.map(c => c.key);
const base = (over: Partial<PreflightInput> = {}): PreflightInput => ({
  now: NOW,
  out: { path: "/private/valx-sg-active", exists: true, insideRepo: false, mode: 0o40700 },
  sample: { path: "/private/valx/sample.json", sha256: "a".repeat(64), pins: sample.pins.length, source: "production" },
  plan,
  planFiles: [{ name: "plan-preview.json", keys }],
  ledger: { exists: false, spent: 0, unconfirmed: 0, results: 0, toSend: plan.totals.worstCase },
  usage: { snapshot: { checkedAt: new Date(NOW - 10 * 60_000).toISOString(), remaining: 5000, extra_requests: 0 }, file: "/private/valx-sg-active/usage.json" },
  apiKeyPresent: true,
  maxCredits: plan.totals.worstCase,
  sold: { path: "/private/valx", plan: true, ledger: true, judgements: "validation-results.csv" },
  ...over,
});
const status = (r: ReturnType<typeof sgPreflight>, check: string) => r.checks.find(c => c.check === check)?.status;

describe("sgPreflight", () => {
  it("everything ready: all OK, and the run gate passes apart from the approval flags", () => {
    const r = sgPreflight(base());
    expect(r.checks.filter(c => c.status !== "ok")).toEqual([]);
    expect(r.gate).toEqual([]);
    expect(formatPreflight(r).join("\n")).toMatch(/gate passes, apart from --execute and --approved-by/);
  });

  it("lists each missing piece: usage.json, its age, key, max-credits, plan file mismatch, ledger", () => {
    const r = sgPreflight(base({
      usage: { snapshot: { checkedAt: new Date(NOW - 2 * 3600_000).toISOString(), remaining: 10 }, file: "u" },
      apiKeyPresent: false,
      maxCredits: 5,
      planFiles: [{ name: "plan.json", keys: keys.slice(1) }],
      ledger: { exists: true, spent: 3, unconfirmed: 1, results: 2, toSend: plan.totals.worstCase - 2 },
    }));
    expect(status(r, "usage.json")).toBe("fail");
    expect(status(r, "SOLDGRAPH_API_KEY")).toBe("fail");
    expect(status(r, "--max-credits")).toBe("fail");
    expect(status(r, "plan file plan.json")).toBe("fail");
    expect(status(r, "ledger")).toBe("warn");
    expect(r.gate.join("\n")).toMatch(/more than 1 hour old/);
    expect(r.gate.join("\n")).toMatch(/SOLDGRAPH_API_KEY is not set/);
    const none = sgPreflight(base({ usage: { snapshot: null, file: null }, maxCredits: null, planFiles: [], sold: null, out: { path: "/x", exists: false, insideRepo: false, mode: null } }));
    expect(status(none, "usage.json")).toBe("fail");
    expect(status(none, "plan file")).toBe("warn");
    expect(status(none, "--out folder")).toBe("fail");
    expect(status(none, "sold experiment (--sold)")).toBe("warn");
  });

  it("never prints the key, only its presence; a group- or world-readable --out is a warning", () => {
    const text = formatPreflight(sgPreflight(base())).join("\n");
    expect(text).toMatch(/SOLDGRAPH_API_KEY: present \(not shown\)/);
    expect(status(sgPreflight(base({ out: { path: "/x", exists: true, insideRepo: false, mode: 0o40755 } })), "--out folder")).toBe("warn");
    expect(status(sgPreflight(base({ out: { path: "/x", exists: true, insideRepo: true, mode: 0o40700 } })), "--out folder")).toBe("fail");
  });

  it("the validation template renders pin and listing images for accepted and rejected rows", () => {
    expect(validationTemplateCheck()).toMatchObject({ status: "ok" });
  });
});
