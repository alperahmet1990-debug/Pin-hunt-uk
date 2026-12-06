import { describe, expect, it } from "vitest";
import { boardSpendUsd, collectorLabel, collectorMetrics, createSpendCap, envPrice, isPublicPinHuntPhoto, LIST_PRICE, MATCHED_MIN, parseMaxUsd } from "./board-bench-collector.mjs";

/** This project's Supabase URL, and a photo in its public catalogue bucket. */
const SUPABASE_URL = "https://stagingref.supabase.co";
const catalogue = (id) => `${SUPABASE_URL}/storage/v1/object/public/pin-catalogue/${id}.jpg`;
const onProject = { supabaseUrl: SUPABASE_URL };

const cand = (pinId, extra = {}) => ({ pinId, title: pinId, collection: "Toy Story", imageUrl: null, confidence: 50, reasoning: "", ...extra });

/** A reviewed pin: suggested `s` at `conf` (checked or not), answered `answer`. */
function item(position, s, conf, { checked = true, answer = s, decision, candidates, pictured = false, answerPictured = false, ...rest } = {}) {
  const list = candidates ?? [cand(s, { verified: checked, imageUrl: pictured ? catalogue(s) : null }), cand("PHUK-OTHER-1"), cand("PHUK-OTHER-2")];
  return {
    position,
    match_status: s ? "suggested" : "unmatched",
    suggested_pin_id: s,
    match_confidence: conf,
    candidates: list,
    decision: decision ?? (answer === s ? "confirmed" : "corrected"),
    decided_pin_id: answer === s ? null : answer,
    exclude_reason: null,
    targetPin: answer ? { imageUrl: answerPictured ? catalogue(answer) : null } : null,
    ...rest,
  };
}

describe("collectorLabel", () => {
  it("shows Matched only for a picture-checked match at or above the threshold", () => {
    expect(collectorLabel(item(1, "A", MATCHED_MIN))).toBe("matched");
    expect(collectorLabel(item(1, "A", MATCHED_MIN - 1))).toBe("not_sure");
    expect(collectorLabel(item(1, "A", 95, { checked: false }))).toBe("not_sure");
  });

  it("shows Not identified below 40%, with no suggestion, or when matching failed", () => {
    expect(collectorLabel(item(1, "A", 39))).toBe("not_identified");
    expect(collectorLabel({ ...item(1, "A", 90), match_status: "unmatched" })).toBe("not_identified");
    expect(collectorLabel({ ...item(1, "A", 90), match_status: "failed" })).toBe("not_identified");
    expect(collectorLabel({ suggested_pin_id: null, match_status: "suggested", candidates: [] })).toBe("not_identified");
  });

  it("doesn't count the check of a different candidate as checking the suggestion", () => {
    const i = item(1, "A", 90, { candidates: [cand("B", { verified: true }), cand("A")] });
    expect(collectorLabel(i)).toBe("not_sure");
  });
});

describe("collectorMetrics", () => {
  const board = (items, stats = {}) => ({ scan: { id: "s1", stats }, items });

  it("measures right-first, top 5 and confidently wrong answers from the review", () => {
    const m = collectorMetrics(board([
      item(1, "A", 92),                                        // matched, right
      item(2, "B", 88, { answer: "PHUK-OTHER-1" }),            // matched, WRONG; right pin ranked 2
      item(3, "C", 55, { answer: "Z" }),                       // not sure, wrong; right pin not in list
      item(4, "D", 30, { answer: "D" }),                       // not identified, right guess
    ]));
    expect(m.answered).toBe(4);
    expect(m.top1).toBe(0.5);
    expect(m.top5).toBe(0.75);
    expect(m.shownMatched).toBe(2);
    expect(m.confidentlyWrong).toBe(1);
    expect(m.confidentlyWrongRate).toBe(0.5);
    expect(m.notSure).toBe(1);
    expect(m.notIdentified).toBe(1);
    expect(m.misses).toEqual([
      { position: 2, shownAs: "matched", suggested: "B", confidence: 88, answer: "PHUK-OTHER-1", answerRank: 2 },
      { position: 3, shownAs: "not_sure", suggested: "C", confidence: 55, answer: "Z", answerRank: null },
    ]);
  });

  it("leaves out boxes that aren't pins and duplicates, and counts undecided pins separately", () => {
    const m = collectorMetrics(board([
      item(1, "A", 90),
      { ...item(2, "B", 90), decision: "excluded", exclude_reason: "not_a_pin" },
      { ...item(3, "A", 90), decision: "excluded", exclude_reason: "duplicate" },
      { ...item(4, "C", 91), decision: "undecided" }, // not in the catalogue, shown as Matched
      { ...item(5, "D", 50), decision: "undecided" },
    ]));
    expect(m.pins).toBe(3);
    expect(m.answered).toBe(1);
    expect(m.undecided).toBe(2);
    expect(m.undecidedShownMatched).toBe(1);
  });

  it("counts only public PinHunt photos as pictures a collector could check", () => {
    const m = collectorMetrics(board([
      item(1, "A", 90, { pictured: true, answerPictured: true }),
      item(2, "B", 90, { answer: "Q", answerPictured: true }),
      item(3, "C", 90),
      item(4, "D", 90),
    ]), undefined, onProject);
    expect(m.suggestionPictured).toBe(0.25);
    expect(m.answerPictured).toBe(0.5);
  });

  it("prices the measured tokens at Luna's list price, plus the Vertex estimate", () => {
    const m = collectorMetrics(board([item(1, "A", 90), item(2, "B", 90)], {
      inputTokens: 1_000_000, outputTokens: 100_000, detectMs: 21_340, matchMs: 64_000,
    }));
    // $0.20 + $0.12 + 2 × $0.0001
    expect(m.costUsd).toBeCloseTo(0.3202, 4);
    expect(m.costPerPinUsd).toBeCloseTo(0.1601, 4);
    expect(m.detectSeconds).toBe(21.3);
    expect(m.matchSeconds).toBe(64);
    expect(LIST_PRICE).toEqual({ inputPerM: 0.2, outputPerM: 1.2 });
  });

  it("can price at another rate", () => {
    const m = collectorMetrics(board([item(1, "A", 90)], { inputTokens: 1_000_000, outputTokens: 0 }), { inputPerM: 1, outputPerM: 6 });
    expect(m.costUsd).toBeCloseTo(1.0001, 4);
  });

  it("copes with an unreviewed, empty board", () => {
    const m = collectorMetrics(board([]));
    expect(m).toMatchObject({ pins: 0, answered: 0, top1: null, top5: null, confidentlyWrongRate: null, costUsd: 0, costPerPinUsd: null });
  });
});

describe("spending cap", () => {
  /** A scanned board whose OpenAI tokens cost exactly `usd` at list price (no pins, so no Vertex estimate). */
  const board = (usd, id = "b") => ({ scan: { id, stats: { inputTokens: (usd * 1e6) / LIST_PRICE.inputPerM, outputTokens: 0 } }, items: [] });

  it("stops before the next board once measured spend reaches the cap", () => {
    const cap = createSpendCap(1.5);
    const uploaded = [];
    for (const b of [board(0.6, "1"), board(0.6, "2"), board(0.6, "3"), board(0.6, "4")]) {
      if (!cap.canUpload()) break;
      uploaded.push(b.scan.id);
      cap.add(b);
    }
    // 0.6 + 0.6 = 1.2 < 1.5, so the third board goes; then 1.8 stops the fourth.
    expect(uploaded).toEqual(["1", "2", "3"]);
    expect(cap.spentUsd).toBeCloseTo(1.8);
    expect(cap.canUpload()).toBe(false);
  });

  it("doesn't count a re-uploaded duplicate, which is reused rather than scanned", () => {
    const cap = createSpendCap(1);
    cap.add(board(0.9));
    cap.add(board(0.9), { duplicate: true });
    expect(cap.spentUsd).toBeCloseTo(0.9);
    expect(cap.canUpload()).toBe(true);
  });

  it("has no limit without --max-usd, but still counts spend", () => {
    const cap = createSpendCap(null);
    cap.add(board(5));
    expect(cap.canUpload()).toBe(true);
    expect(cap.spentUsd).toBeCloseTo(5);
  });

  it("without --max-usd, a board with no token counts doesn't stop the run; its cost is just unknown", () => {
    const cap = createSpendCap(null);
    expect(() => cap.add({ scan: { id: "x", stats: {} }, items: [] })).not.toThrow();
    expect(cap.unknownBoards).toBe(1);
    expect(cap.spentUsd).toBe(0);
  });

  it("with --max-usd, fails loudly when a board reports no token counts, instead of counting $0", () => {
    const cap = createSpendCap(1);
    for (const stats of [undefined, {}, { inputTokens: 1000 }, { inputTokens: "1000", outputTokens: 0 }, { inputTokens: -1, outputTokens: 0 }]) {
      expect(() => cap.add({ scan: { id: "x", stats }, items: [] })).toThrow(/no token counts/);
    }
    expect(cap.spentUsd).toBe(0);
    expect(boardSpendUsd({ scan: { stats: { inputTokens: 0, outputTokens: 0 } }, items: [] })).toBe(0);
  });

  it("accepts only a positive number of dollars for --max-usd", () => {
    expect(parseMaxUsd(null)).toBeNull();
    expect(parseMaxUsd(undefined)).toBeNull();
    expect(parseMaxUsd("1.50")).toBe(1.5);
    for (const v of ["0", "-1", "", " ", "abc", "Infinity", "--no-public", true]) {
      expect(() => parseMaxUsd(v)).toThrow(/positive number of dollars/);
    }
  });

  it("keeps an explicit price override of 0, and rejects a non-number", () => {
    expect(envPrice(undefined, 0.2)).toBe(0.2);
    expect(envPrice("", 0.2)).toBe(0.2);
    expect(envPrice("0", 0.2)).toBe(0);
    expect(envPrice("0.5", 0.2)).toBe(0.5);
    expect(() => envPrice("cheap", 0.2)).toThrow();
    expect(() => envPrice("-1", 0.2)).toThrow();
  });

  it("reports the measured OpenAI cost and the Vertex estimate separately", () => {
    const m = collectorMetrics({ scan: { stats: { inputTokens: 1e6, outputTokens: 0 } }, items: [item(1, "A", 80)] });
    expect(m.aiCostUsd).toBeCloseTo(0.2);
    expect(m.vertexEstimateUsd).toBeCloseTo(0.0001);
    expect(m.costUsd).toBeCloseTo(0.2001);
  });
});

describe("public PinHunt photos only", () => {
  const PUBLIC = catalogue("PHUK-1");
  const PNP = "https://cdn.pinandpop.com/pins/77.jpg";
  const SIGNED = `${SUPABASE_URL}/storage/v1/object/sign/pin-catalogue/PHUK-1.jpg?token=xyz`;
  const ok = (url, view = {}) => isPublicPinHuntPhoto(url, view, SUPABASE_URL);

  it("accepts only a photo in this project's public pin-catalogue bucket, over https", () => {
    expect(ok(PUBLIC)).toBe(true);
    for (const url of [
      PNP,
      "https://pinandpop.com/x.jpg",
      "https://pinandpop.com.evil.example/a.jpg",
      "https://img/PHUK-1.jpg",
      "https://otherref.supabase.co/storage/v1/object/public/pin-catalogue/PHUK-1.jpg", // another project
      PUBLIC.replace("https:", "http:"),
      `${SUPABASE_URL}/storage/v1/object/public/board-scans/s1/crops/001.jpg`, // another bucket
      `${SUPABASE_URL}/storage/v1/object/public/pin-contributed-images/x.jpg`, // not yet published
      `${SUPABASE_URL}/storage/v1/object/public/pin-catalogue-evil/x.jpg`,
      SIGNED,
      `${PUBLIC}?token=abc`,
      "data:image/jpeg;base64,AAAA",
      "not a url",
      "",
      null,
      undefined,
    ]) {
      expect(ok(url)).toBe(false);
    }
  });

  it("counts nothing without this project's URL", () => {
    expect(isPublicPinHuntPhoto(PUBLIC, {}, undefined)).toBe(false);
    expect(isPublicPinHuntPhoto(PUBLIC, {}, "http://127.0.0.1:9")).toBe(false);
  });

  it("refuses a URL that is one of the board's Pin & Pop references, even in the catalogue bucket", () => {
    expect(ok(PUBLIC, { pinAndPop: { "PHUK-1": { imageUrl: PUBLIC, externalId: "77" } } })).toBe(false);
    expect(ok(PUBLIC, { pinAndPop: {} })).toBe(true);
  });

  it("doesn't count a Pin & Pop, other-host or private picture as one a collector could check", () => {
    const withPic = (pos, s, url) => {
      const it = item(pos, s, 80, { candidates: [cand(s, { verified: true, imageUrl: url })] });
      return { ...it, targetPin: { imageUrl: url } };
    };
    const view = {
      scan: { stats: {} },
      items: [withPic(1, "A", PUBLIC), withPic(2, "B", PNP), withPic(3, "C", "https://elsewhere.example/3.jpg"), withPic(4, "D", SIGNED)],
    };
    const m = collectorMetrics(view, undefined, onProject);
    expect(m.suggestionPictured).toBe(0.25);
    expect(m.answerPictured).toBe(0.25);
  });

  it("reports cost as unknown, not $0, when the board gave no token counts", () => {
    expect(collectorMetrics({ scan: { stats: {} }, items: [] }).costKnown).toBe(false);
    expect(collectorMetrics({ scan: { stats: { inputTokens: 0, outputTokens: 0 } }, items: [] }).costKnown).toBe(true);
    expect(collectorMetrics({ scan: {}, metrics: { inputTokens: 10, outputTokens: 1 }, items: [] }).costKnown).toBe(true);
  });
});
