/**
 * Bundle entry for scripts/valuation-experiment/experiment.mjs (#1118):
 * everything the script needs from the service code, plus the Soldgraph
 * client pieces it builds a run client from. Importing this connects to
 * nothing.
 */
import { SCENARIO_DEFS, scenarioSearch, type SampleFile } from "./core";

export * from "./core";
export * from "./sample";
export * from "./runner";
export * from "./analyse";
export * from "./ledger";
export * from "./server-usage";
export * from "./validation-page";
export * from "./validation-combine";
export * from "./active";
export * from "./active-run";
export * from "./active-analyse";
export * from "./sg-active";
export * from "./budget";
export * from "./calibrate";
export * from "./preflight";
export * from "./rounding";
export { searchItemSummariesRaw, ebayConfigured } from "../../ebay";
export { fixtureSample } from "./fixture";
export { createSoldgraphClient, InMemoryUsageStore, monthOf } from "../../soldgraph/client";
export { SupabaseUsageStore } from "../../soldgraph/supabase-usage-store";

/** sample.csv for the maintainer to eyeball: one row per pin with the A/C queries. */
export function sampleCsvRows(sample: SampleFile): string[][] {
  const head = [
    "pinhunt_id", "market", "stratum", "tags", "searched_before", "title", "set", "origin", "edition", "le_size", "release_year",
    "title_query (A/B)", "enriched_q1 (C/D)", "enriched_fallback",
  ];
  const rows = sample.pins.map(p => {
    const t = scenarioSearch(p.pin, SCENARIO_DEFS.A.strategy);
    const e = scenarioSearch(p.pin, SCENARIO_DEFS.C.strategy);
    return [
      p.pinhuntId, p.market, p.stratum, p.tags.join(" "), p.searchedBefore ? "yes" : "no", p.pin.title, p.pin.collection,
      p.pin.origin ?? "", p.pin.edition ?? "", p.pin.limitedEditionSize != null ? String(p.pin.limitedEditionSize) : "",
      p.pin.releaseYear != null ? String(p.pin.releaseYear) : "", t.q1 ?? "", e.q1 ?? "", e.fallback ?? "",
    ];
  });
  return [head, ...rows];
}
