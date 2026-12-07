import { describe, expect, it } from "vitest";
import { DEFAULT_SELLERS, detailsBudget, lastJson, parseNightlyArgs, planNightly, shareCalls, skipReason, withoutExamples, detailsAfterVariations } from "./seller-nightly.mjs";

describe("parseNightlyArgs", () => {
  it("defaults to a dry run, every seller, queueing off", () => {
    const o = parseNightlyArgs([]);
    expect(o).toMatchObject({ apply: false, sellers: DEFAULT_SELLERS, queueLimit: 0, detailsCalls: 2000, reserve: 2500 });
  });
  it("refuses bad values", () => {
    expect(() => parseNightlyArgs(["--sellers", "My D Pins"])).toThrow(/isn't an eBay username/);
    expect(() => parseNightlyArgs(["--details-calls", "9000"])).toThrow(/0 to 4000/);
    expect(() => parseNightlyArgs(["--queue", "600"])).toThrow(/0 to 500/);
    expect(() => parseNightlyArgs(["--wat"])).toThrow(/Unknown option/);
  });
});

describe("eBay budget", () => {
  it("keeps the reserve and spends nothing when the remaining count is unknown", () => {
    expect(detailsBudget({ asked: 2000, remaining: 4970, reserve: 2500 })).toBe(2000);
    expect(detailsBudget({ asked: 2000, remaining: 3000, reserve: 2500 })).toBe(500);
    expect(detailsBudget({ asked: 2000, remaining: 1000, reserve: 2500 })).toBe(0);
    expect(detailsBudget({ asked: 2000, remaining: undefined, reserve: 2500 })).toBe(0);
  });
  it("shares calls evenly and never above the per-command cap", () => {
    expect(shareCalls(2000, ["a", "b", "c", "d"])).toEqual({ a: 500, b: 500, c: 500, d: 500 });
    expect(shareCalls(4000, ["a"])).toEqual({ a: 1000 });
  });
});

describe("planNightly", () => {
  it("runs cheapest first per seller, adds --apply only when asked, and skips empty steps", () => {
    const o = { sellers: ["a", "b"], storeLimit: 100, queueLimit: 0, apply: true };
    const plan = planNightly(o, { a: 10, b: 0 });
    expect(plan.map((s) => `${s.seller}:${s.step}`)).toEqual(["a:precheck", "a:details", "a:store-photos", "b:precheck", "b:store-photos"]);
    expect(plan.every((s) => s.args.at(-1) === "--apply")).toBe(true);
    expect(plan.find((s) => s.step === "details")).toMatchObject({ ebay: true, args: ["details", "--seller", "a", "--max-calls", "10", "--apply"] });
    expect(plan.find((s) => s.step === "precheck").args).toEqual(["precheck", "--seller", "a", "--limit", "1000", "--retry-after-days", "7", "--apply"]);
  });
  it("queues only when --queue is set, and a dry run never applies", () => {
    const plan = planNightly({ sellers: ["a"], storeLimit: 0, queueLimit: 50, apply: false }, { a: 0 });
    expect(plan.map((s) => s.step)).toEqual(["precheck", "queue"]);
    expect(plan.some((s) => s.args.includes("--apply"))).toBe(false);
  });
});

describe("--match", () => {
  it("is off by default, and adds one match step after every seller", () => {
    expect(parseNightlyArgs([]).match).toBe(false);
    const o = parseNightlyArgs(["--match", "--apply", "--sellers", "aa,bb"]);
    const plan = planNightly(o, { aa: 0, bb: 0 });
    expect(plan.map((s) => `${s.seller}:${s.step}`)).toEqual(["aa:precheck", "aa:store-photos", "bb:precheck", "bb:store-photos", "all:match"]);
    expect(plan.at(-1)).toMatchObject({ script: "bulk-images-process.mjs", args: [], needs: "OPENAI_API_KEY", applyOnly: true });
    expect(planNightly(parseNightlyArgs(["--apply"]), {}).some((s) => s.step === "match")).toBe(false);
  });
  it("is skipped on a dry run and without the OpenAI key, and runs otherwise", () => {
    const step = planNightly(parseNightlyArgs(["--match", "--sellers", "aa"]), { aa: 0 }).at(-1);
    expect(skipReason(step, { apply: false, env: { OPENAI_API_KEY: "k" } })).toMatch(/dry run/);
    expect(skipReason(step, { apply: true, env: {} })).toBe("OPENAI_API_KEY is not set");
    expect(skipReason(step, { apply: true, env: { OPENAI_API_KEY: "k" } })).toBeNull();
    expect(skipReason(planNightly(parseNightlyArgs(["--sellers", "aa"]), { aa: 0 })[0], { apply: false, env: {} })).toBeNull();
  });
});

describe("--variations", () => {
  it("is off by default; with it, each seller starts with variations on the same budget", () => {
    expect(parseNightlyArgs([]).variations).toBe(false);
    const plan = planNightly(parseNightlyArgs(["--variations", "--apply", "--sellers", "aa,bb"]), { aa: 100, bb: 0 });
    expect(plan.map((s) => `${s.seller}:${s.step}`)).toEqual(["aa:variations", "aa:precheck", "aa:details", "aa:store-photos", "bb:precheck", "bb:store-photos"]);
    expect(plan[0]).toMatchObject({ ebay: true, args: ["variations", "--seller", "aa", "--max-calls", "100", "--apply"] });
  });
  it("details gets what variations left", () => {
    const details = planNightly(parseNightlyArgs(["--variations", "--sellers", "aa"]), { aa: 100 }).find((s) => s.step === "details");
    expect(detailsAfterVariations(details, 0)).toEqual(details.args);
    expect(detailsAfterVariations(details, 30)).toEqual(["details", "--seller", "aa", "--max-calls", "70"]);
    expect(detailsAfterVariations(details, 100)).toBeNull();
  });
});

describe("--drafts", () => {
  const ME = "4f1c2a9e-1111-4222-8333-944455556666";
  it("is off by default, needs the maintainer's profile id, and caps the count", () => {
    expect(parseNightlyArgs([])).toMatchObject({ draftsLimit: 0, draftsBy: null });
    expect(planNightly(parseNightlyArgs(["--sellers", "aa"]), { aa: 0 }).some((s) => s.step === "drafts")).toBe(false);
    expect(() => parseNightlyArgs(["--drafts", "20"])).toThrow(/--drafts-by/);
    expect(() => parseNightlyArgs(["--drafts", "20", "--drafts-by", "me"])).toThrow(/UUID/);
    expect(() => parseNightlyArgs(["--drafts", "201", "--drafts-by", ME])).toThrow(/0 to 200/);
  });
  it("drafts after the photos are stored and before queueing, per seller", () => {
    const plan = planNightly(parseNightlyArgs(["--drafts", "20", "--drafts-by", ME, "--queue", "50", "--apply", "--sellers", "aa"]), { aa: 10 });
    expect(plan.map((s) => s.step)).toEqual(["precheck", "details", "store-photos", "drafts", "queue"]);
    expect(plan[3]).toMatchObject({ ebay: false, args: ["drafts", "--seller", "aa", "--limit", "20", "--submitted-by", ME, "--apply"] });
    const dry = planNightly(parseNightlyArgs(["--drafts", "20", "--drafts-by", ME, "--sellers", "aa"]), { aa: 0 });
    expect(dry.find((s) => s.step === "drafts").args.includes("--apply")).toBe(false);
  });
});

describe("lastJson", () => {
  it("finds the last printed JSON object", () => {
    expect(lastJson('precheck: 200 checked\nprecheck:\n{\n  "checked": 2,\n  "x": { "y": 1 }\n}\nDry run.')).toEqual({ checked: 2, x: { y: 1 } });
    expect(lastJson("nothing here")).toBeNull();
  });
});

describe("withoutExamples", () => {
  it("drops listing examples and keeps the counts", () => {
    expect(withoutExamples({ checked: 3, examples: ["a title"] })).toEqual({ checked: 3 });
    expect(withoutExamples(null)).toBeNull();
  });
});
