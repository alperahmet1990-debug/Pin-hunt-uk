/**
 * Pure-parameter switches for the single pin scan (routes/scan.ts), for the
 * benchmark's variant matrix (docs/launch-audit/19b, section 3.2). Every one
 * defaults to the scan's behaviour before it existed: unset, empty or
 * invalid values mean "as before". Documented in .env.staging.example.
 *
 *   SCAN_RANK_MAX_CANDIDATES   catalogue candidates the ranking reads    default 150 (K1)
 *   SCAN_RANK_IMAGE_DETAIL     photo detail sent to the ranking:         default high (S1)
 *                              high | low | auto
 *   OPENAI_SCAN_DESCRIBE_REASONING_EFFORT   per-stage reasoning effort, default: the global
 *   OPENAI_SCAN_RANK_REASONING_EFFORT       OPENAI_SCAN_REASONING_EFFORT (E1/E2); same
 *   OPENAI_SCAN_VERIFY_REASONING_EFFORT     values (none|minimal|low|medium|high|off)
 *
 * Existing switches the matrix also uses (unchanged): OPENAI_SCAN_MODEL,
 * OPENAI_SCAN_DESCRIBE_MODEL, OPENAI_SCAN_REASONING_EFFORT,
 * SCAN_ALWAYS_COMPARE, SCAN_MAX_REFERENCES, SCAN_PICTURE_SEARCH.
 */

/** Catalogue candidates searched per scan (the board scanner's cap). */
export const DEFAULT_SCAN_RANK_MAX_CANDIDATES = 150;
/** Upper bound for SCAN_RANK_MAX_CANDIDATES: the ranking prompt grows ~45 tokens per candidate. */
export const MAX_SCAN_RANK_MAX_CANDIDATES = 300;

export function scanRankMaxCandidates(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.SCAN_RANK_MAX_CANDIDATES?.trim();
  const n = raw ? Number(raw) : NaN;
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_SCAN_RANK_MAX_CANDIDATES) : DEFAULT_SCAN_RANK_MAX_CANDIDATES;
}

export type ImageDetail = "high" | "low" | "auto";
export const DEFAULT_SCAN_RANK_IMAGE_DETAIL: ImageDetail = "high";

export function scanRankImageDetail(env: NodeJS.ProcessEnv = process.env): ImageDetail {
  const v = env.SCAN_RANK_IMAGE_DETAIL?.trim().toLowerCase();
  return v === "high" || v === "low" || v === "auto" ? v : DEFAULT_SCAN_RANK_IMAGE_DETAIL;
}
