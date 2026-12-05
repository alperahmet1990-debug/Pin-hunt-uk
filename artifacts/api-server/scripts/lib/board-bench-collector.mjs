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
    if (i.targetPin?.imageUrl) answerPictured++;
  }
  // What a collector would see before deciding: the suggestion's public photo.
  const suggested = pins.filter((i) => i.suggested_pin_id);
  for (const i of suggested) {
    const c = (i.candidates ?? []).find((x) => x.pinId === i.suggested_pin_id);
    if (c?.imageUrl) suggestionPictured++;
  }
  // Pins you couldn't place (left undecided): shown as "Matched" is a confident wrong answer.
  const undecidedShownMatched = undecided.filter((i) => collectorLabel(i) === "matched").length;

  const stats = view.scan?.stats ?? {};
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
    costUsd: Math.round((aiCostUsd + vertexUsd) * 10000) / 10000,
    costPerPinUsd: suggested.length ? Math.round(((aiCostUsd + vertexUsd) / suggested.length) * 100000) / 100000 : null,
    misses,
  };
}
