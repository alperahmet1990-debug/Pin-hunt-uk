/**
 * TEMPORARY minimal implementation of the source-controls interface.
 * The real file comes from branch claude/asking-safeguards; drop this commit
 * when merging. Same exported signatures, same env lists:
 *
 *   MARKET_SOURCES_DISABLED_INGEST
 *   MARKET_SOURCES_DISABLED_VALUATION
 *   MARKET_SOURCES_DISABLED_DISPLAY
 *
 * Each is a comma-separated list of exact source ids
 * ("soldgraph:ebay_gb_active") or whole providers ("ebay_browse:*").
 * A listed source is disabled at that stage; anything else is enabled.
 */
export type SourceStage = "ingest" | "valuation" | "display";

const STAGES: readonly SourceStage[] = ["ingest", "valuation", "display"];

const envName = (stage: SourceStage) => `MARKET_SOURCES_DISABLED_${stage.toUpperCase()}`;

function disabledList(stage: SourceStage, env: NodeJS.ProcessEnv): string[] {
  return String(env[envName(stage)] ?? "")
    .split(",")
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
}

export function isSourceEnabled(sourceId: string, stage: SourceStage, env: NodeJS.ProcessEnv = process.env): boolean {
  const id = sourceId.trim().toLowerCase();
  const provider = id.includes(":") ? id.slice(0, id.indexOf(":")) : id;
  for (const entry of disabledList(stage, env)) {
    if (entry === id) return false;
    if (entry.endsWith(":*") && entry.slice(0, -2) === provider) return false;
  }
  return true;
}

export function sourceControlsSummary(env: NodeJS.ProcessEnv = process.env): Record<SourceStage, { disabled: string[] }> {
  return Object.fromEntries(STAGES.map(s => [s, { disabled: disabledList(s, env) }])) as Record<SourceStage, { disabled: string[] }>;
}
