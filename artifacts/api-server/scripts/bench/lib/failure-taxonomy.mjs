/**
 * Failure taxonomy for the scan benchmark (docs/launch-audit/19b): given one
 * bench case's ground truth, catalogue facts and the scan's diagnostics,
 * say whether it was right (top 1, top 3) and, when top 1 is wrong, why.
 * Pure: no I/O. The bench runner joins the truth to the diagnostics AFTER
 * the scan, so the pipeline never sees labels.
 *
 * Classes, checked in this order (the first that applies wins):
 *
 *   missing_catalogue_record      the pin isn't in the catalogue (or the photo
 *                                 is UNKNOWN_ and the scan still named a pin)
 *   incorrect_catalogue_metadata  the maintainer flagged the true pin's
 *                                 catalogue details as wrong (title, character,
 *                                 set, duplicate…): a search or ranking built on
 *                                 them can't be blamed
 *   candidate_retrieval           the true pin never reached the candidates the
 *                                 ranking read
 *   missing_catalogue_image       it was a candidate but has no usable picture
 *                                 (no public photo, no Pin & Pop reference, or
 *                                 one the maintainer marked unusable), so the
 *                                 picture check couldn't confirm it
 *   ai_ranking_or_verification    it was a candidate with a usable picture, and
 *                                 the ranking or the picture check chose another
 *                                 pin. `detail` says which:
 *                                   verify_demoted  rank had it first, verify moved it
 *                                   verify_missed   rank had it in its top 3, verify didn't pick it
 *                                   rank_missed     not in rank's top 3 (verify couldn't recover it)
 *                                   rank_only       verify didn't run, rank chose another pin
 */

export const FAILURE_CLASSES = Object.freeze([
  "missing_catalogue_record",
  "missing_catalogue_image",
  "candidate_retrieval",
  "ai_ranking_or_verification",
  "incorrect_catalogue_metadata",
]);

const ids = (list) => (list ?? []).map((x) => (typeof x === "string" ? x : x?.pinId)).filter(Boolean).map((s) => String(s).toUpperCase());

/** True when any metadata flag is set (an object of booleans, or `true`). */
function metadataWrong(flags) {
  if (flags === true) return true;
  if (!flags || typeof flags !== "object") return false;
  return Object.values(flags).some((v) => v === true);
}

/**
 * @param {object} c
 * @param {string|null} c.truthId              the pin's PinHunt id; null for an UNKNOWN_ photo
 * @param {string[]} [c.alternates]            duplicate catalogue entries that also count as right
 * @param {boolean} [c.truthInCatalogue]       the id exists in the catalogue (default true when truthId is set)
 * @param {boolean} [c.truthHasUsableImage]    public photo or Pin & Pop reference, good enough to compare
 * @param {Array<string|{pinId:string}>} [c.candidateIds]  every candidate the ranking read, in order
 * @param {Array<string|{pinId:string}>} [c.rankTop3]
 * @param {Array<string|{pinId:string}>|null} [c.verifyTop3]  null/empty when verify didn't run
 * @param {Array<string|{pinId:string}>} [c.finalTop3]  what the collector was shown (default: verify's, else rank's)
 * @param {string} [c.status]                  the scan's status ("suggested" | "unmatched" | …)
 * @param {object|boolean} [c.metadataFlags]   e.g. { wrongTitle: true, wrongCharacter: false }
 * @returns {{ correctTop1: boolean, correctTop3: boolean, failureClass: string|null, detail: string|null }}
 */
export function classifyCase(c) {
  const verifyTop3 = ids(c.verifyTop3);
  const verifyRan = verifyTop3.length > 0;
  const rankTop3 = ids(c.rankTop3);
  const shown = c.finalTop3 ? ids(c.finalTop3) : verifyRan ? verifyTop3 : rankTop3;

  // An UNKNOWN_ photo: right only when the scan didn't claim a pin.
  if (!c.truthId) {
    const ok = c.status === "unmatched" || shown.length === 0;
    return { correctTop1: ok, correctTop3: ok, failureClass: ok ? null : "missing_catalogue_record", detail: ok ? null : "named_a_pin_for_unknown" };
  }

  const truth = new Set([c.truthId, ...(c.alternates ?? [])].map((s) => String(s).toUpperCase()));
  const hit = (list) => list.some((id) => truth.has(id));
  const correctTop1 = shown.length > 0 && truth.has(shown[0]);
  const correctTop3 = hit(shown.slice(0, 3));
  const result = (failureClass, detail = null) => ({ correctTop1, correctTop3, failureClass, detail });
  if (correctTop1) return result(null);

  if (c.truthInCatalogue === false) return result("missing_catalogue_record");
  if (metadataWrong(c.metadataFlags)) return result("incorrect_catalogue_metadata");
  if (!hit(ids(c.candidateIds))) return result("candidate_retrieval");
  if (c.truthHasUsableImage === false) return result("missing_catalogue_image");

  if (!verifyRan) return result("ai_ranking_or_verification", "rank_only");
  if (rankTop3.length > 0 && truth.has(rankTop3[0])) return result("ai_ranking_or_verification", "verify_demoted");
  if (hit(rankTop3)) return result("ai_ranking_or_verification", "verify_missed");
  return result("ai_ranking_or_verification", "rank_missed");
}
