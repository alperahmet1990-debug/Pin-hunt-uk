import { afterEach, describe, expect, it, vi } from "vitest";
import { isSourceEnabled, resetSourceControlWarningsForTests, sourceControlsSummary } from "./source-controls";

// Source controls (pending licence clarification, 11 Dec 2026).

const GB = "ebay_browse:ebay_gb_active";
const US = "ebay_browse:ebay_us_active";
const SG = "soldgraph:ebay_gb_sold";

afterEach(() => {
  vi.restoreAllMocks();
  resetSourceControlWarningsForTests();
});

describe("isSourceEnabled", () => {
  it("unset or empty: every source enabled at every stage (today's behaviour)", () => {
    for (const stage of ["ingest", "valuation", "display"] as const) {
      expect(isSourceEnabled(GB, stage, {})).toBe(true);
      expect(isSourceEnabled(SG, stage, { MARKET_SOURCES_DISABLED_INGEST: "", MARKET_SOURCES_DISABLED_VALUATION: " , ", MARKET_SOURCES_DISABLED_DISPLAY: "" })).toBe(true);
    }
  });

  it("an exact id disables only that source, only at that stage", () => {
    const env = { MARKET_SOURCES_DISABLED_VALUATION: GB };
    expect(isSourceEnabled(GB, "valuation", env)).toBe(false);
    expect(isSourceEnabled(US, "valuation", env)).toBe(true);
    expect(isSourceEnabled(GB, "ingest", env)).toBe(true);
    expect(isSourceEnabled(GB, "display", env)).toBe(true);
  });

  it("a provider prefix disables every source of that provider and nothing else", () => {
    const env = { MARKET_SOURCES_DISABLED_INGEST: "ebay_browse:*" };
    expect(isSourceEnabled(GB, "ingest", env)).toBe(false);
    expect(isSourceEnabled(US, "ingest", env)).toBe(false);
    expect(isSourceEnabled("ebay_browse:v1_estimate", "ingest", env)).toBe(false);
    expect(isSourceEnabled(SG, "ingest", env)).toBe(true);
    expect(isSourceEnabled("ebay_browse_other:x", "ingest", env)).toBe(true);
  });

  it("tolerates whitespace and case, in the list and in the id", () => {
    const env = { MARKET_SOURCES_DISABLED_DISPLAY: "  EBAY_BROWSE:*  ,Soldgraph:Vinted_GB_Active " };
    expect(isSourceEnabled(" Ebay_Browse:ebay_gb_active ", "display", env)).toBe(false);
    expect(isSourceEnabled("soldgraph:vinted_gb_active", "display", env)).toBe(false);
    expect(isSourceEnabled(SG, "display", env)).toBe(true);
  });

  it("ignores invalid entries, warning once per entry", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const env = { MARKET_SOURCES_DISABLED_VALUATION: "*, ebay_browse, ebay browse:*, :*, ebay_browse:ebay_gb_active" };
    expect(isSourceEnabled(US, "valuation", env)).toBe(true);
    expect(isSourceEnabled(GB, "valuation", env)).toBe(false);
    expect(isSourceEnabled(SG, "valuation", env)).toBe(true);
    expect(warn).toHaveBeenCalledTimes(4);
    expect(String(warn.mock.calls[0][0])).toContain("MARKET_SOURCES_DISABLED_VALUATION");
  });

  it("a bare * never disables everything", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(isSourceEnabled(SG, "ingest", { MARKET_SOURCES_DISABLED_INGEST: "*" })).toBe(true);
  });

  it("reads process.env when no env is given", () => {
    const before = process.env.MARKET_SOURCES_DISABLED_DISPLAY;
    process.env.MARKET_SOURCES_DISABLED_DISPLAY = "ebay_browse:*";
    try {
      expect(isSourceEnabled(GB, "display")).toBe(false);
    } finally {
      if (before === undefined) delete process.env.MARKET_SOURCES_DISABLED_DISPLAY;
      else process.env.MARKET_SOURCES_DISABLED_DISPLAY = before;
    }
  });
});

describe("sourceControlsSummary", () => {
  it("lists normalised, de-duplicated valid entries per stage", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(sourceControlsSummary({
      MARKET_SOURCES_DISABLED_INGEST: "ebay_browse:*, EBAY_BROWSE:*",
      MARKET_SOURCES_DISABLED_VALUATION: "ebay_browse:ebay_gb_active, bad entry",
    })).toEqual({
      ingest: { disabled: ["ebay_browse:*"] },
      valuation: { disabled: ["ebay_browse:ebay_gb_active"] },
      display: { disabled: [] },
    });
  });
});
