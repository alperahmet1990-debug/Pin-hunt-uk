/**
 * Per-scan diagnostics for the pin-scan benchmark (docs/launch-audit/19b,
 * section 6.4). Collected on every scan; how much of it goes where:
 *
 *   - the `[scan] timings:` log line gets a compact summary (scanLogFields):
 *     models, token totals, estimated cost, candidate count, verify decision,
 *     whether verify changed the top pick, the top look-alike distance and
 *     Vision/picture-index durations. No pin ids, photo text or user data.
 *   - the full object (pin ids, distances, per-call usage) is returned in the
 *     response's `diagnostics` field ONLY when the request asks for it (the
 *     DIAGNOSTICS_HEADER header, or `diagnostics: true` in the body) AND the
 *     server confirms the caller is an admin (profiles.is_admin, checked with
 *     the service key; fails closed). Collectors never get it, and asking
 *     for it costs a collector nothing (the admin check only runs when asked).
 *
 * Nothing here changes what the scan does.
 */
import { estimateCostUsd, type CallTokens } from "./modelPrices";

/** Header an admin client (or the bench) sends to ask for diagnostics. */
export const DIAGNOSTICS_HEADER = "x-pinhunt-scan-diagnostics";
/** Candidate ids returned in diagnostics (the rank's whole list at today's cap). */
export const DIAGNOSTICS_MAX_CANDIDATE_IDS = 150;
/** Look-alikes (ids + distances) returned in diagnostics. */
export const DIAGNOSTICS_MAX_LOOKALIKES = 30;

export type ScanStage = "describe" | "rank" | "verify";

export interface ScanCallRecord {
  stage: ScanStage;
  model: string;
  /** Effort sent on the attempt that answered (null: none sent). */
  reasoningEffort: string | null;
  /**
   * Effort sent first and rejected by the model, when withScanReasoning had
   * to retry without it (scanReasoning.ts); otherwise null.
   */
  reasoningEffortRejected: string | null;
  /** Detail of each image sent, in order: the photo first, then any references. */
  imageDetail: string[];
  tokens: CallTokens;
  /** Estimated USD (modelPrices.ts), or null when the model's price is unknown. */
  costUsd: number | null;
  finishReason: string | null;
}

export interface RankedPick { pinId: string; confidence: number }

export interface ScanDiagnostics {
  config: Record<string, string | number | boolean | null>;
  calls: ScanCallRecord[];
  totals: { inputTokens: number; outputTokens: number; cachedInputTokens: number; reasoningTokens: number | null; costUsd: number | null; costComplete: boolean };
  candidates: { count: number; fromLookalikes: number; photoPeers: number; ids: string[] };
  rankTop3: RankedPick[];
  verifyTop3: RankedPick[];
  finalTop3: RankedPick[];
  verify: { plan: string | null; ran: boolean; skippedReason: string | null; changedTopPick: boolean | null; referencesWanted: number; referencesShown: number; highDetail: number };
  pictureIndex: { on: boolean; ms: number | null; count: number; nearest: Array<{ pinId: string; distance: number | null }>; topDistance: number | null; margin: number | null };
  vision: { ms: number | null; resultCount: number | null; ocrLines: number; logos: number; webEntities: number; bestGuessLabels: number; searchTerms: number };
}

type UsageLike = {
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  prompt_tokens_details?: { cached_tokens?: number | null } | null;
  completion_tokens_details?: { reasoning_tokens?: number | null } | null;
} | null | undefined;

/**
 * Records the reasoning effort each attempt of ONE model call actually sent.
 * withScanReasoning may call twice (with the effort, then without it after a
 * rejection), so a fresh log per call keeps both, and calls never share one.
 */
export function effortsSent() {
  const sent: Array<string | null> = [];
  return {
    sent: sent as ReadonlyArray<string | null>,
    note(extra: { reasoning_effort?: string }) { sent.push(extra.reasoning_effort ?? null); },
  };
}

const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Token counts from an OpenAI chat-completions response (zeros when it has no usage). */
export function callTokens(resp: { usage?: UsageLike } | null | undefined): CallTokens {
  const u = resp?.usage;
  const reasoning = u?.completion_tokens_details?.reasoning_tokens;
  return {
    inputTokens: n(u?.prompt_tokens),
    outputTokens: n(u?.completion_tokens),
    cachedInputTokens: n(u?.prompt_tokens_details?.cached_tokens),
    reasoningTokens: typeof reasoning === "number" && Number.isFinite(reasoning) ? reasoning : null,
  };
}

const picks = (list: ReadonlyArray<{ pinId: string; confidence: unknown }>): RankedPick[] =>
  list.slice(0, 3).map((m) => ({ pinId: String(m.pinId), confidence: Math.round(Number(m.confidence) || 0) }));

/** True when the request asks for diagnostics (header "1"/"true", or body `diagnostics: true`). */
export function diagnosticsRequested(headers: Record<string, unknown>, body: unknown): boolean {
  const h = headers[DIAGNOSTICS_HEADER];
  const value = Array.isArray(h) ? h[0] : h;
  if (typeof value === "string" && ["1", "true"].includes(value.trim().toLowerCase())) return true;
  return (body as { diagnostics?: unknown } | null)?.diagnostics === true;
}

export function createScanTrace(config: ScanDiagnostics["config"], startedAt: number = performance.now()) {
  const d: ScanDiagnostics = {
    config,
    calls: [],
    totals: { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: null, costUsd: null, costComplete: true },
    candidates: { count: 0, fromLookalikes: 0, photoPeers: 0, ids: [] },
    rankTop3: [],
    verifyTop3: [],
    finalTop3: [],
    verify: { plan: null, ran: false, skippedReason: null, changedTopPick: null, referencesWanted: 0, referencesShown: 0, highDetail: 0 },
    pictureIndex: { on: false, ms: null, count: 0, nearest: [], topDistance: null, margin: null },
    vision: { ms: null, resultCount: null, ocrLines: 0, logos: 0, webEntities: 0, bestGuessLabels: 0, searchTerms: 0 },
  };
  const since = () => Math.round(performance.now() - startedAt);

  return {
    data: d,
    /** One model call's response (null when it timed out or failed: no tokens are known). */
    call(stage: ScanStage, model: string, effort: string | null | ReadonlyArray<string | null>, imageDetail: string[], resp: { usage?: UsageLike; choices?: Array<{ finish_reason?: string | null }> } | null) {
      const tokens = callTokens(resp);
      const costUsd = resp ? estimateCostUsd(model, tokens) : 0;
      // A list is every attempt in order: the last one answered, an earlier
      // one (if any) was the effort the model rejected.
      const attempts = typeof effort === "string" || effort === null ? [effort] : effort;
      const reasoningEffort = attempts.length ? attempts[attempts.length - 1] : null;
      const reasoningEffortRejected = attempts.length > 1 ? attempts[0] : null;
      d.calls.push({ stage, model, reasoningEffort, reasoningEffortRejected, imageDetail, tokens, costUsd, finishReason: resp?.choices?.[0]?.finish_reason ?? null });
      const t = d.totals;
      t.inputTokens += tokens.inputTokens;
      t.outputTokens += tokens.outputTokens;
      t.cachedInputTokens += tokens.cachedInputTokens;
      if (tokens.reasoningTokens !== null) t.reasoningTokens = (t.reasoningTokens ?? 0) + tokens.reasoningTokens;
      if (costUsd === null) t.costComplete = false;
      else t.costUsd = Math.round(((t.costUsd ?? 0) + costUsd) * 1e7) / 1e7;
    },
    /** Vision settled (time since the scan started, as it runs alongside describe). */
    vision(signals: { ocrLines?: string[]; logos?: string[]; webEntities?: string[]; bestGuessLabels?: string[] } | null) {
      d.vision.ms = since();
      if (!signals) return;
      d.vision.ocrLines = signals.ocrLines?.length ?? 0;
      d.vision.logos = signals.logos?.length ?? 0;
      d.vision.webEntities = signals.webEntities?.length ?? 0;
      d.vision.bestGuessLabels = signals.bestGuessLabels?.length ?? 0;
      d.vision.resultCount = d.vision.ocrLines + d.vision.logos + d.vision.webEntities + d.vision.bestGuessLabels;
    },
    visionTerms(count: number) { d.vision.searchTerms = count; },
    pictureIndexOn(on: boolean) { d.pictureIndex.on = on; },
    /** The picture index's nearest pins (closest first), with distances when known. */
    pictureIndex(rows: ReadonlyArray<{ pinhuntId: string; distance: number | null }>) {
      d.pictureIndex.ms = since();
      d.pictureIndex.count = rows.length;
      d.pictureIndex.nearest = rows.slice(0, DIAGNOSTICS_MAX_LOOKALIKES).map((r) => ({ pinId: r.pinhuntId, distance: r.distance }));
      const [a, b] = rows;
      d.pictureIndex.topDistance = a?.distance ?? null;
      d.pictureIndex.margin = a?.distance != null && b?.distance != null ? Math.round((b.distance - a.distance) * 1e6) / 1e6 : null;
    },
    pictureIndexSettled() { if (d.pictureIndex.ms === null) d.pictureIndex.ms = since(); },
    candidates(ids: string[], fromLookalikes: number, photoPeers: number) {
      d.candidates = { count: ids.length, fromLookalikes, photoPeers, ids: ids.slice(0, DIAGNOSTICS_MAX_CANDIDATE_IDS) };
    },
    rank(matches: ReadonlyArray<{ pinId: string; confidence: unknown }>) { d.rankTop3 = picks(matches); },
    verifyPlan(plan: string, compare: boolean) {
      d.verify.plan = plan;
      if (!compare) d.verify.skippedReason = plan;
    },
    verifySkipped(reason: string) { if (!d.verify.ran) d.verify.skippedReason = reason; },
    references(wanted: number, shown: number, highDetail: number) {
      Object.assign(d.verify, { referencesWanted: wanted, referencesShown: shown, highDetail: Math.min(highDetail, shown) });
    },
    verified(reranked: ReadonlyArray<{ pinId: string; confidence: unknown }>) {
      d.verify.ran = true;
      d.verify.skippedReason = null;
      d.verifyTop3 = picks(reranked);
      const before = d.rankTop3[0]?.pinId ?? null;
      d.verify.changedTopPick = before === null ? null : d.verifyTop3[0]?.pinId !== before;
    },
    final(matches: ReadonlyArray<{ pinId: string; confidence: unknown }>) { d.finalTop3 = picks(matches); },
  };
}

export type ScanTrace = ReturnType<typeof createScanTrace>;

/**
 * The compact summary for the `[scan] timings:` log line: counts, models,
 * tokens and cost only. No pin ids, photo text, OCR or user data.
 */
export function scanLogFields(d: ScanDiagnostics): Record<string, unknown> {
  const out: Record<string, unknown> = {
    models: d.calls.map((c) => `${c.stage}:${c.model}${c.reasoningEffort ? `/${c.reasoningEffort}` : ""}`),
    tok: { in: d.totals.inputTokens, out: d.totals.outputTokens, cached: d.totals.cachedInputTokens, reasoning: d.totals.reasoningTokens },
    usd: d.totals.costComplete ? d.totals.costUsd : null,
    usdKnown: d.totals.costUsd,
    cands: d.candidates.count,
    verifyPlan: d.verify.plan,
    verifyRan: d.verify.ran,
    verifyChanged: d.verify.changedTopPick,
    refs: d.verify.referencesShown,
    visionMs: d.vision.ms,
    visionHits: d.vision.resultCount,
    indexMs: d.pictureIndex.on ? d.pictureIndex.ms : null,
    indexHits: d.pictureIndex.on ? d.pictureIndex.count : null,
    indexTop: d.pictureIndex.topDistance,
    indexMargin: d.pictureIndex.margin,
  };
  return out;
}
