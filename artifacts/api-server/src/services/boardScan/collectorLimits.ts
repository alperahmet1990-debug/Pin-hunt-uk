/**
 * Limits for collector board scans (#923), set by the go decision on #921
 * (7 Dec 2026): at most $0.15 of AI per board and 60 pins per board. Each can
 * be changed with an environment variable, without a code change.
 *
 *   BOARD_SCAN_COLLECTOR_MAX_PINS     pins per board                  default 60
 *   BOARD_SCAN_COLLECTOR_MAX_USD      AI spend per board (USD)        default 0.15
 *   BOARD_SCAN_COLLECTOR_USER_DAILY   boards per collector, 24 h      default 3
 *   BOARD_SCAN_COLLECTOR_DAILY_USD    all collectors together, 24 h   default 10
 *                                     (boards allowed = this ÷ the per-board ceiling)
 *   BOARD_SCAN_USD_PER_M_INPUT / _OUTPUT  token prices               default 0.20 / 1.20
 *
 * Token prices are gpt-5.6-luna's list prices, as in the board bench.
 */
import type { TokenUsage } from "./detect";

const positive = (raw: string | undefined, fallback: number) => {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export function collectorEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BOARD_SCAN_COLLECTOR_ENABLED === "true";
}

export const collectorMaxPins = (env: NodeJS.ProcessEnv = process.env) => Math.floor(positive(env.BOARD_SCAN_COLLECTOR_MAX_PINS, 60));
export const collectorBoardCeilingUsd = (env: NodeJS.ProcessEnv = process.env) => positive(env.BOARD_SCAN_COLLECTOR_MAX_USD, 0.15);
export const collectorUserDailyBoards = (env: NodeJS.ProcessEnv = process.env) => Math.floor(positive(env.BOARD_SCAN_COLLECTOR_USER_DAILY, 3));
export const collectorDailyBudgetUsd = (env: NodeJS.ProcessEnv = process.env) => positive(env.BOARD_SCAN_COLLECTOR_DAILY_USD, 10);

/** Boards all collectors may start in 24 h: every board is assumed to cost its full ceiling. */
export function collectorGlobalDailyBoards(env: NodeJS.ProcessEnv = process.env): number {
  return Math.floor(collectorDailyBudgetUsd(env) / collectorBoardCeilingUsd(env) + 1e-9);
}

/** Days a collector's board and its crops are kept (a crop sent in lives on as its own copy). */
export const COLLECTOR_RETENTION_DAYS = 30;

/** AI spend in USD for some token usage. */
export function usageUsd(usage: Pick<TokenUsage, "inputTokens" | "outputTokens">, env: NodeJS.ProcessEnv = process.env): number {
  const inPerM = positive(env.BOARD_SCAN_USD_PER_M_INPUT, 0.2);
  const outPerM = positive(env.BOARD_SCAN_USD_PER_M_OUTPUT, 1.2);
  return ((usage.inputTokens ?? 0) * inPerM + (usage.outputTokens ?? 0) * outPerM) / 1e6;
}

/**
 * A crop a collector sent from a board (#923) is stored as
 * `{userId}/{pinId}/board-{itemId}.jpg` in pin-contributed-images. The
 * review queue (#929) tells these apart from other contributions by that
 * file name, and finds the board through board_scan_items.pin_image_id.
 */
export const collectorCropPath = (userId: string, pinId: string, itemId: string) => `${userId}/${pinId}/board-${itemId}.jpg`;
/** Postgres LIKE pattern matching collectorCropPath (and nothing a normal contribution is named). */
export const COLLECTOR_CROP_LIKE = "%/board-%";
