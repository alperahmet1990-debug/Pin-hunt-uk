import { describe, expect, it } from "vitest";
import { isCurrentAsking, MIN_ASKING_LISTINGS, summariseAsking, type AskingRow } from "./asking";

// LW-P03 (#912): eBay asking-price ranges per market from stored rows.

const NOW = Date.parse("2026-12-06T12:00:00Z");
const GB = "ebay_browse:ebay_gb_active";
const US = "ebay_browse:ebay_us_active";
const row = (price: number | string | null, over: Partial<AskingRow> = {}): AskingRow => ({
  source_id: GB, price, currency: "GBP", price_kind: "active", accepted: true,
  expires_at: "2026-12-20T00:00:00Z", last_seen_at: "2026-12-05T08:00:00Z", end_state: "active", ended_at: null, ...over,
});

describe("asking-price range", () => {
  it("needs 4 current listings: 3 give nothing", () => {
    expect(MIN_ASKING_LISTINGS).toBe(4);
    expect(summariseAsking([row(8), row(10), row(14)], NOW)).toEqual([]);
  });

  it("4 or more give low, median, high, count and the newest date", () => {
    const out = summariseAsking([
      row(14), row("8.00"), row(10, { last_seen_at: "2026-12-06T07:00:00Z" }), row(12.5),
    ], NOW);
    expect(out).toEqual([{
      kind: "asking", market: "UK", currency: "GBP", sourceId: GB, sourceIds: [GB],
      sources: [{ sourceId: GB, marketplace: "ebay", label: "Listed on eBay UK", count: 4 }],
      low: 8, median: 11.25, high: 14, count: 4, latestSeenDate: "2026-12-06",
    }]);
  });

  it("ignores expired, ended, unmatched and priceless listings", () => {
    const now = [row(10), row(11), row(12)];
    const stale = [
      row(1, { expires_at: "2026-12-01T00:00:00Z" }),
      row(2, { end_state: "sold" }),
      row(3, { end_state: "ended_unknown" }),
      row(4, { ended_at: "2026-12-04T00:00:00Z" }),
      row(5, { accepted: false }),
      row(null),
      row(0),
    ];
    expect(summariseAsking([...now, ...stale], NOW)).toEqual([]);
    expect(summariseAsking([...now, row(13, { end_state: null })], NOW)[0]).toMatchObject({ low: 10, high: 13, count: 4 });
  });

  it("never mixes in sold evidence, other sources or another currency", () => {
    const rows = [
      row(10), row(11), row(12),
      row(50, { price_kind: "sold" }),
      row(51, { price_kind: "sold_possible_offer" }),
      row(52, { source_id: "soldgraph:ebay_gb_sold" }),
      row(53, { source_id: "soldgraph:vinted_gb_active" }),
      row(54, { currency: "EUR" }),
    ];
    expect(summariseAsking(rows, NOW)).toEqual([]);
    expect(isCurrentAsking(row(10, { currency: "USD" }), NOW)).toBe(false);
  });

  it("keeps UK and US apart, each in its own currency", () => {
    const us = (p: number) => row(p, { source_id: US, currency: "USD" });
    const out = summariseAsking([row(8), row(9), row(10), row(11), us(20), us(22), us(24), us(30), us(40)], NOW);
    expect(out.map((r) => [r.market, r.currency, r.low, r.median, r.high, r.count])).toEqual([
      ["UK", "GBP", 8, 9.5, 11, 4],
      ["US", "USD", 20, 24, 40, 5],
    ]);
  });

  it("one market can show while the other has too few", () => {
    const us = (p: number) => row(p, { source_id: US, currency: "USD" });
    expect(summariseAsking([row(8), row(9), row(10), row(11), us(20)], NOW).map((r) => r.market)).toEqual(["UK"]);
  });
});
