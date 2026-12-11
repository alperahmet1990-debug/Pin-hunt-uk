/**
 * Opt-in for Soldgraph ACTIVE-listing sources (eBay active, Vinted, Whatnot),
 * pending Soldgraph's written answer on storing active rows and publishing
 * derived asking estimates (docs/launch-audit/19h §9, private).
 *
 * A Soldgraph active source is usable at a stage only when BOTH hold:
 *   1. it is listed in MARKET_SOURCES_ENABLED_ACTIVE (comma-separated exact
 *      ids, or "soldgraph:*"); unset or empty = none, the default;
 *   2. source-controls.ts doesn't disable it for that stage
 *      (MARKET_SOURCES_DISABLED_{INGEST,VALUATION,DISPLAY}).
 * Its market_sources row must also be enabled for the refresh to search it
 * (migration 118 seeds the eBay active rows disabled). Nothing here turns a
 * source on by itself.
 *
 * Sold sources and every other provider are unchanged: only the
 * source-controls lists apply to them.
 */
import { isSourceEnabled, type SourceStage } from "./source-controls";

export const ACTIVE_OPT_IN_ENV = "MARKET_SOURCES_ENABLED_ACTIVE";

/** True for a Soldgraph active-listing source id ("soldgraph:<marketplace>_<cc>_active"). */
export function requiresActiveOptIn(sourceId: string): boolean {
  return /^soldgraph:[a-z0-9]+_[a-z]{2}_active$/.test(sourceId);
}

/** Listed in MARKET_SOURCES_ENABLED_ACTIVE (exact id or "soldgraph:*"). */
export function activeSourceOptedIn(sourceId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const list = String(env[ACTIVE_OPT_IN_ENV] ?? "")
    .split(",")
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  const id = sourceId.toLowerCase();
  return list.includes(id) || list.includes("soldgraph:*");
}

/** Whether a source may be used at `stage`: source controls, plus the opt-in for Soldgraph active sources. */
export function sourceAllowed(sourceId: string, stage: SourceStage, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!isSourceEnabled(sourceId, stage, env)) return false;
  return !requiresActiveOptIn(sourceId) || activeSourceOptedIn(sourceId, env);
}

/** The requested sources that may not be searched (ingest stage), for refusals and plans. */
/** Requested ids that need the active opt-in and don't have it. */
export function activeNotOptedIn(sourceIds: readonly string[], env: NodeJS.ProcessEnv = process.env): string[] {
  return sourceIds.filter(id => requiresActiveOptIn(id) && !activeSourceOptedIn(id, env));
}

export function ingestBlockedSources(sourceIds: readonly string[], env: NodeJS.ProcessEnv = process.env): string[] {
  return sourceIds.filter(id => !sourceAllowed(id, "ingest", env));
}
