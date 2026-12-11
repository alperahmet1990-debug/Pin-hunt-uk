import { describe, expect, it } from "vitest";
import { activeSourceOptedIn, ingestBlockedSources, requiresActiveOptIn, sourceAllowed } from "./active-sources";

describe("Soldgraph active-source opt-in", () => {
  it("applies to Soldgraph active ids only; sold and other providers are unchanged", () => {
    for (const id of ["soldgraph:ebay_gb_active", "soldgraph:ebay_us_active", "soldgraph:ebay_fr_active", "soldgraph:vinted_gb_active", "soldgraph:vinted_fr_active", "soldgraph:whatnot_us_active"]) {
      expect(requiresActiveOptIn(id)).toBe(true);
    }
    for (const id of ["soldgraph:ebay_gb_sold", "ebay_browse:ebay_gb_active", "soldgraph_seller_images:x"]) expect(requiresActiveOptIn(id)).toBe(false);
  });

  it("is off by default at every stage, and nothing turns on by itself", () => {
    for (const stage of ["ingest", "valuation", "display"] as const) {
      expect(sourceAllowed("soldgraph:ebay_gb_active", stage, {})).toBe(false);
      expect(sourceAllowed("soldgraph:ebay_gb_sold", stage, {})).toBe(true);
    }
    expect(activeSourceOptedIn("soldgraph:ebay_gb_active", { MARKET_SOURCES_ENABLED_ACTIVE: "" })).toBe(false);
  });

  it("opt-in by exact id or soldgraph:*, then source controls still apply per stage", () => {
    const env = { MARKET_SOURCES_ENABLED_ACTIVE: " soldgraph:ebay_gb_active ", MARKET_SOURCES_DISABLED_DISPLAY: "soldgraph:*" };
    expect(sourceAllowed("soldgraph:ebay_gb_active", "ingest", env)).toBe(true);
    expect(sourceAllowed("soldgraph:ebay_gb_active", "valuation", env)).toBe(true);
    expect(sourceAllowed("soldgraph:ebay_gb_active", "display", env)).toBe(false);
    expect(sourceAllowed("soldgraph:ebay_us_active", "ingest", env)).toBe(false);
    expect(sourceAllowed("soldgraph:vinted_gb_active", "ingest", { MARKET_SOURCES_ENABLED_ACTIVE: "soldgraph:*" })).toBe(true);
    expect(ingestBlockedSources(["soldgraph:ebay_gb_sold", "soldgraph:vinted_gb_active"], {})).toEqual(["soldgraph:vinted_gb_active"]);
  });
});
