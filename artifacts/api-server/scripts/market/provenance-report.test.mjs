import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { classify, parseArgs, reconstructSources, recordedSources, resolveOutDir, selectOnly } from "./provenance-report.mjs";

// Read-only provenance report (pending licence clarification, 11 Dec 2026).

const REPO = "/repo";
const markets = new Map([
  ["soldgraph:ebay_gb_sold", "UK"],
  ["ebay_browse:ebay_gb_active", "UK"],
  ["ebay_browse:ebay_us_active", "US"],
]);

describe("provenance report", () => {
  it("needs --out, outside the repository", () => {
    expect(() => parseArgs([])).toThrow(/--out/);
    expect(() => parseArgs(["--apply"])).toThrow(/Unknown/);
    expect(parseArgs(["--out", "/x", "--production", "ref"])).toEqual({ outDir: "/x", production: "ref" });
    expect(() => resolveOutDir("/repo/docs", REPO)).toThrow(/outside the repository/);
    expect(() => resolveOutDir("/repo", REPO)).toThrow(/outside the repository/);
    expect(resolveOutDir("/private/provenance", REPO)).toBe("/private/provenance");
    expect(resolveOutDir("~/PinHunt-Private/provenance", REPO)).toBe(path.join(os.homedir(), "PinHunt-Private/provenance"));
  });

  it("exposes select only", () => {
    const table = { select: vi.fn(() => "q"), insert: vi.fn(), delete: vi.fn(), update: vi.fn(), upsert: vi.fn() };
    const db = selectOnly({ from: () => table, rpc: vi.fn() });
    expect(Object.keys(db)).toEqual(["from"]);
    expect(Object.keys(db.from("t"))).toEqual(["select"]);
    expect(db.from("t").select("a")).toBe("q");
  });

  it("reads recorded sources from sources and source_summaries", () => {
    expect(recordedSources({
      sources: [{ source_id: "ebay_browse:ebay_gb_active" }],
      source_summaries: [{ source_id: "soldgraph:ebay_gb_sold" }, { source_id: "ebay_browse:ebay_gb_active" }],
    })).toEqual(["ebay_browse:ebay_gb_active", "soldgraph:ebay_gb_sold"]);
  });

  it("reconstructs from same-market listings observed by calculated_at, when nothing is recorded", () => {
    const listings = new Map([["p1", [
      { source_id: "ebay_browse:ebay_gb_active", first_seen_at: "2026-12-04T10:00:00Z" },
      { source_id: "ebay_browse:ebay_us_active", first_seen_at: "2026-12-04T10:00:00Z" },
      { source_id: "soldgraph:ebay_gb_sold", sold_date: "2026-12-20T00:00:00Z" },
    ]]]);
    const row = { pin_id: "p1", market: "UK", calculated_at: "2026-12-05T00:00:00Z", sources: [], sold_count: 0, active_count: 4, fair: "10" };
    expect(reconstructSources(row, listings, markets)).toEqual(["ebay_browse:ebay_gb_active"]);
    expect(classify(row, listings, markets)).toEqual({ basis: "reconstructed", sources: ["ebay_browse:ebay_gb_active"] });
    expect(classify({ ...row, sources: [{ source_id: "soldgraph:ebay_gb_sold" }] }, listings, markets))
      .toEqual({ basis: "recorded", sources: ["soldgraph:ebay_gb_sold"] });
    expect(classify({ ...row, active_count: 0, fair: null }, listings, markets)).toEqual({ basis: "none", sources: [] });
  });
});
