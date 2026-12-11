/**
 * Known list prices for the OpenAI models the pin scan can use, in USD per
 * million tokens. One place, so the scan's cost estimates (scanDiagnostics.ts)
 * and the bench scripts agree.
 *
 * Only prices the repo already relies on are filled in. A model whose price
 * hasn't been checked is listed with null prices: its cost comes out as
 * null ("unknown"), never a guess. Fill one in only from OpenAI's pricing
 * page, with the date checked.
 *
 *   gpt-5.6-luna  $0.20 in / $1.20 out — board bench LIST_PRICE
 *                 (scripts/lib/board-bench-collector.mjs) and
 *                 boardScan/collectorLimits.ts.
 *   gpt-5.5       unknown: PR #955 says it "wasn't checked".
 *   gpt-6-luna    unknown: only "about half gpt-5.6-luna per token"
 *                 (services/bulkImages/deps.ts), not a list price.
 *
 * Cached input: no cached-input price is known for any of them, so cached
 * prompt tokens are charged at the full input price (an upper bound). The
 * token counts themselves are always reported, so a later price fix can
 * re-cost a run. Reasoning tokens are part of completion_tokens and are
 * billed as output: they're not added a second time.
 */

export interface ModelPrice {
  /** USD per million input (prompt) tokens, or null when unknown. */
  inputPerM: number | null;
  /** USD per million output (completion, incl. reasoning) tokens, or null when unknown. */
  outputPerM: number | null;
  /** USD per million cached input tokens, or null to charge them at inputPerM. */
  cachedInputPerM: number | null;
}

export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = Object.freeze({
  "gpt-5.6-luna": { inputPerM: 0.2, outputPerM: 1.2, cachedInputPerM: null },
  "gpt-5.5": { inputPerM: null, outputPerM: null, cachedInputPerM: null },
  "gpt-6-luna": { inputPerM: null, outputPerM: null, cachedInputPerM: null },
});

export interface CallTokens {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  /** Null when the API didn't say. */
  reasoningTokens: number | null;
}

/** The price for `model`, or null when it isn't in the table. */
export function modelPrice(model: string): ModelPrice | null {
  return Object.prototype.hasOwnProperty.call(MODEL_PRICES, model) ? MODEL_PRICES[model] : null;
}

/** Estimated USD for one call's tokens, or null when the model's price is unknown. */
export function estimateCostUsd(model: string, tokens: Pick<CallTokens, "inputTokens" | "outputTokens" | "cachedInputTokens">): number | null {
  const price = modelPrice(model);
  if (!price || price.inputPerM === null || price.outputPerM === null) return null;
  const cached = Math.max(0, Math.min(tokens.cachedInputTokens || 0, tokens.inputTokens || 0));
  const fresh = Math.max(0, (tokens.inputTokens || 0) - cached);
  const cachedPerM = price.cachedInputPerM ?? price.inputPerM;
  const usd = (fresh * price.inputPerM + cached * cachedPerM + (tokens.outputTokens || 0) * price.outputPerM) / 1e6;
  return Math.round(usd * 1e7) / 1e7;
}
