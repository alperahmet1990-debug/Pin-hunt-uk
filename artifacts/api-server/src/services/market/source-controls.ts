/**
 * Market data source controls (pending licence clarification, 11 Dec 2026).
 * See docs/market-data/RIGHTS.md §3a.
 *
 * Three independent, reversible switches, one per stage a source's data
 * passes through:
 *   ingest     a refresh may fetch and store new rows from the source
 *   valuation  stored rows from the source may feed a calculated value, and
 *              a stored value built from the source may be published
 *   display    figures derived from the source may be shown to collectors
 *
 * Env (read on every call, so a Render env change takes effect on restart
 * without a code change):
 *   MARKET_SOURCES_DISABLED_INGEST
 *   MARKET_SOURCES_DISABLED_VALUATION
 *   MARKET_SOURCES_DISABLED_DISPLAY
 * Each is a comma list of exact source ids (`ebay_browse:ebay_gb_active`) or
 * provider prefixes ending in `:*` (`ebay_browse:*`). Matching ignores case
 * and surrounding whitespace. Entries that are neither are ignored, with one
 * warning per distinct entry per process.
 *
 * Unset or empty = every source enabled at that stage (today's behaviour).
 * Nothing here deletes or rewrites data: a disabled source's rows stay
 * stored, and enabling it again restores the previous behaviour.
 */

export type SourceStage = "ingest" | "valuation" | "display";

export const SOURCE_STAGES: readonly SourceStage[] = ["ingest", "valuation", "display"];

export const SOURCE_CONTROL_ENV: Readonly<Record<SourceStage, string>> = {
  ingest: "MARKET_SOURCES_DISABLED_INGEST",
  valuation: "MARKET_SOURCES_DISABLED_VALUATION",
  display: "MARKET_SOURCES_DISABLED_DISPLAY",
};

/** provider:name, lower case: letters, digits and underscores on each side. */
const EXACT_RE = /^[a-z0-9_]+:[a-z0-9_]+$/;
/** provider:* */
const PREFIX_RE = /^[a-z0-9_]+:\*$/;

const warned = new Set<string>();

function warnOnce(envName: string, entry: string): void {
  const key = `${envName}|${entry}`;
  if (warned.has(key)) return;
  warned.add(key);
  // The entry is an operator-typed source id, never a secret.
  console.warn(`[source-controls] ${envName}: ignoring "${entry.slice(0, 80)}" (expected provider:name or provider:*)`);
}

/** The valid, normalised entries of one stage's env list, in order, without duplicates. */
function disabledEntries(stage: SourceStage, env: NodeJS.ProcessEnv): string[] {
  const name = SOURCE_CONTROL_ENV[stage];
  const raw = env[name];
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const entry = part.trim().toLowerCase();
    if (!entry) continue;
    if (!EXACT_RE.test(entry) && !PREFIX_RE.test(entry)) {
      warnOnce(name, entry);
      continue;
    }
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

/**
 * Whether `sourceId` may be used at `stage`. True unless the stage's env
 * list names the source exactly or by its provider prefix. A source id that
 * isn't provider:name is only ever matched exactly (never by prefix).
 */
export function isSourceEnabled(sourceId: string, stage: SourceStage, env: NodeJS.ProcessEnv = process.env): boolean {
  const entries = disabledEntries(stage, env);
  if (entries.length === 0) return true;
  const id = String(sourceId ?? "").trim().toLowerCase();
  const colon = id.indexOf(":");
  const prefix = colon > 0 ? `${id.slice(0, colon)}:*` : null;
  return !entries.some(e => e === id || (prefix !== null && e === prefix));
}

/** The disabled entries per stage, normalised (for logs, admin and dry runs). */
export function sourceControlsSummary(env: NodeJS.ProcessEnv = process.env): Record<SourceStage, { disabled: string[] }> {
  return {
    ingest: { disabled: disabledEntries("ingest", env) },
    valuation: { disabled: disabledEntries("valuation", env) },
    display: { disabled: disabledEntries("display", env) },
  };
}

/** Tests: forget which entries were already warned about. */
export function resetSourceControlWarningsForTests(): void {
  warned.clear();
}
