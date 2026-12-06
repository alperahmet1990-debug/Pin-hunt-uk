/**
 * Collector-view measurements for the board-scan benchmark
 * (scripts/board-scan-benchmark.mjs `report`). Read-only: computed from a
 * reviewed board's view (GET /admin/board-scans/:id), with no AI calls.
 *
 * They answer "would this work for a collector?", which the admin metrics
 * don't: how often a pin would be shown as Matched and be wrong, how often
 * the right pin is in the top 5 a collector could pick from, and whether the
 * collector could check the suggestion against a picture they're allowed to
 * see (a public PinHunt photo; Pin & Pop references never count).
 *
 * How to review a board for this: confirm or correct every pin, mark boxes
 * that aren't pins "Not a pin", add missed pins, and leave a pin that isn't
 * in the catalogue undecided.
 */

/** A collector would see "Matched" from here (the admin tool's auto-clean threshold). */
export const MATCHED_MIN = 70;
/** Below this a checked match shows as "Not identified" (boardScan/match.ts MATCH_VERIFIED_MIN). */
export const IDENTIFIED_MIN = 40;
/** OpenAI list price for gpt-5.6-luna, USD per million tokens (developers.openai.com, Dec 2026). */
export const LIST_PRICE = { inputPerM: 0.2, outputPerM: 1.2 };

const ratio = (n, d) => (d > 0 ? n / d : null);

/**
 * Whether a collector could be shown this picture: the pin's own public
 * PinHunt catalogue photo. In the board view, a candidate's `imageUrl` and
 * `targetPin.imageUrl` both come from `pins.image_url` (boardScan/match.ts,
 * store.pinImageState); Pin & Pop references arrive separately, in
 * `view.pinAndPop`, and only for the App Creator. This still refuses, in case
 * that ever changes: a Pin & Pop host, a URL that is one of the view's Pin &
 * Pop references, and a signed (private) storage link such as a board crop.
 */
export function isPublicPinHuntPhoto(url, view = {}) {
  if (typeof url !== "string" || url.trim() === "") return false;
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  const host = u.hostname.toLowerCase();
  if (host === "pinandpop.com" || host.endsWith(".pinandpop.com")) return false;
  if (u.pathname.includes("/storage/v1/object/sign/") || u.searchParams.has("token")) return false;
  const refs = Object.values(view.pinAndPop ?? {}).map((r) => r?.imageUrl).filter(Boolean);
  return !refs.includes(url);
}

function targetOf(item) {
  if (item.decision === "excluded") return null;
  return item.decided_pin_id ?? item.suggested_pin_id ?? null;
}

/** How the scan presented this pin, as a collector version would label it. */
export function collectorLabel(item) {
  if (!item.suggested_pin_id || item.match_status === "unmatched" || item.match_status === "failed") return "not_identified";
  const top = (item.candidates ?? [])[0];
  const checked = top?.pinId === item.suggested_pin_id ? top.verified === true : false;
  const confidence = item.match_confidence ?? 0;
  if (confidence < IDENTIFIED_MIN) return "not_identified";
  if (checked && confidence >= MATCHED_MIN) return "matched";
  return "not_sure";
}

/**
 * @param {{ scan: object, items: object[], metrics?: object }} view
 * @param {{ inputPerM?: number, outputPerM?: number }} [price]
 */
export function collectorMetrics(view, price = LIST_PRICE) {
  const items = (view.items ?? []).filter((i) => !(i.decision === "excluded" && i.exclude_reason === "not_a_pin"));
  const pins = items.filter((i) => !(i.decision === "excluded" && i.exclude_reason === "duplicate"));
  const answered = pins.filter((i) => i.decision === "confirmed" || i.decision === "corrected");
  const undecided = pins.filter((i) => i.decision === "undecided");

  let top1 = 0;
  let top5 = 0;
  let shownMatched = 0;
  let confidentlyWrong = 0;
  let notSure = 0;
  let notIdentified = 0;
  let suggestionPictured = 0;
  let answerPictured = 0;
  const misses = [];
  for (const i of answered) {
    const target = targetOf(i);
    const label = collectorLabel(i);
    const ids = (i.candidates ?? []).map((c) => c.pinId);
    const rank = target ? ids.indexOf(target) + 1 : 0;
    const right = !!target && target === i.suggested_pin_id;
    if (right) top1++;
    if (rank >= 1 && rank <= 5) top5++;
    if (label === "matched") shownMatched++;
    if (label === "matched" && !right) confidentlyWrong++;
    if (label === "not_sure") notSure++;
    if (label === "not_identified") notIdentified++;
    if (!right) {
      misses.push({
        position: i.position,
        shownAs: label,
        suggested: i.suggested_pin_id,
        confidence: i.match_confidence,
        answer: target,
        answerRank: rank || null,
      });
    }
    if (isPublicPinHuntPhoto(i.targetPin?.imageUrl, view)) answerPictured++;
  }
  // What a collector would see before deciding: the suggestion's public photo.
  const suggested = pins.filter((i) => i.suggested_pin_id);
  for (const i of suggested) {
    const c = (i.candidates ?? []).find((x) => x.pinId === i.suggested_pin_id);
    if (isPublicPinHuntPhoto(c?.imageUrl, view)) suggestionPictured++;
  }
  // Pins you couldn't place (left undecided): shown as "Matched" is a confident wrong answer.
  const undecidedShownMatched = undecided.filter((i) => collectorLabel(i) === "matched").length;

  const stats = view.scan?.stats ?? {};
  // Token counts as the board view reports them (scan.stats, falling back to metrics).
  const tokensKnown = hasTokenCounts(stats) || hasTokenCounts(view.metrics);
  const inputTokens = stats.inputTokens ?? view.metrics?.inputTokens ?? 0;
  const outputTokens = stats.outputTokens ?? view.metrics?.outputTokens ?? 0;
  const aiCostUsd = (inputTokens * (price.inputPerM ?? LIST_PRICE.inputPerM) + outputTokens * (price.outputPerM ?? LIST_PRICE.outputPerM)) / 1e6;
  // Vertex picture search: about $0.0001 per pin matched (estimate, not measured).
  const vertexUsd = suggested.length * 0.0001;

  return {
    pins: pins.length,
    answered: answered.length,
    undecided: undecided.length,
    top1: ratio(top1, answered.length),
    top5: ratio(top5, answered.length),
    shownMatched,
    confidentlyWrong,
    confidentlyWrongRate: ratio(confidentlyWrong, shownMatched),
    notSure,
    notIdentified,
    undecidedShownMatched,
    suggestionPictured: ratio(suggestionPictured, suggested.length),
    answerPictured: ratio(answerPictured, answered.length),
    detectSeconds: stats.detectMs != null ? Math.round(stats.detectMs / 100) / 10 : null,
    matchSeconds: stats.matchMs != null ? Math.round(stats.matchMs / 100) / 10 : null,
    inputTokens,
    outputTokens,
    // False when the board reported no token counts: the costs below are then unknown, not $0.
    costKnown: tokensKnown,
    // Measured OpenAI tokens at the given price, and the Vertex estimate, kept apart.
    aiCostUsd: Math.round(aiCostUsd * 10000) / 10000,
    vertexEstimateUsd: Math.round(vertexUsd * 10000) / 10000,
    costUsd: Math.round((aiCostUsd + vertexUsd) * 10000) / 10000,
    costPerPinUsd: suggested.length ? Math.round(((aiCostUsd + vertexUsd) / suggested.length) * 100000) / 100000 : null,
    misses,
  };
}

/**
 * A price per million tokens from the environment: unset or blank keeps the
 * list price; anything else must be a number of dollars, 0 included.
 */
export function envPrice(raw, fallback) {
  if (raw == null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`price per million tokens must be a number of dollars, got "${raw}"`);
  return n;
}

/** --max-usd: null when not given; otherwise a positive number of dollars. */
export function parseMaxUsd(raw) {
  if (raw == null) return null;
  const n = Number(raw);
  if (raw === true || String(raw).trim() === "" || !Number.isFinite(n) || n <= 0) {
    throw new Error("--max-usd needs a positive number of dollars.");
  }
  return n;
}

/**
 * What one uploaded board cost, from the token counts the board view
 * (GET /admin/board-scans/:id returns `scan.stats`, which
 * boardScan/pipeline.ts mergeUsage fills) reports. Missing counts throw
 * rather than count as $0, so the spending cap can't silently stop working.
 */
const isCount = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0;
function hasTokenCounts(o) {
  return !!o && isCount(o.inputTokens) && isCount(o.outputTokens);
}

export function boardSpendUsd(view, price = LIST_PRICE) {
  if (!hasTokenCounts(view?.scan?.stats)) {
    throw new Error(`board ${view?.scan?.id ?? "?"} reports no token counts (scan.stats.inputTokens/outputTokens), so its cost is unknown. Stopping rather than counting it as $0.`);
  }
  return collectorMetrics(view, price).costUsd;
}

/**
 * The spending cap for `upload`: checked before each board, so the run stops
 * once measured spend reaches maxUsd. One board can take it past the cap,
 * since a board's cost is known only once it has been scanned.
 * A re-uploaded duplicate is reused, not rescanned, and costs nothing.
 * With a cap, a board with no token counts throws (its cost is unknown).
 * Without one, nothing is enforced: such a board just leaves spend unknown.
 */
export function createSpendCap(maxUsd, price = LIST_PRICE) {
  let spentUsd = 0;
  let unknown = 0;
  return {
    get spentUsd() { return spentUsd; },
    /** Boards whose cost couldn't be measured (only possible without a cap). */
    get unknownBoards() { return unknown; },
    canUpload: () => maxUsd == null || spentUsd < maxUsd,
    add(view, { duplicate = false } = {}) {
      if (duplicate) return spentUsd;
      if (maxUsd == null && !hasTokenCounts(view?.scan?.stats)) {
        unknown++;
        return spentUsd;
      }
      spentUsd += boardSpendUsd(view, price);
      return spentUsd;
    },
  };
}
