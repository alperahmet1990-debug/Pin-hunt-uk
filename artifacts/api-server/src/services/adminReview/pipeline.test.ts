import { describe, expect, it } from "vitest";
import { pipelineSummary } from "./pipeline";
import { createReviewDb } from "./fakeReviewDb.test-helper";

// #931: the image pipeline card's summary.

const NOW = Date.parse("2026-12-07T09:00:00Z");
const ENV = { BULK_IMAGE_MATCHER_ENABLED: "true", BOARD_SCAN_ENABLED: "true" } as NodeJS.ProcessEnv;
const seller = (name: string, finished: string | null, status: string | null, over: Record<string, unknown> = {}) => ({
  id: name, platform_username: name, status: "active", last_sync_finished_at: finished, last_sync_status: status, ...over,
});

describe("pipelineSummary", () => {
  it("reports the last seller run: worst seller of that run, and photos stored in the day before it", async () => {
    const db = createReviewDb({
      authorised_sellers: [
        seller("a", "2026-12-07T03:10:00Z", "ok"),
        seller("b", "2026-12-07T03:40:00Z", "partial"),
        seller("c", "2026-12-05T03:00:00Z", "failed"),         // an older run: not counted
        seller("d", null, null),                               // never ran
        seller("e", "2026-12-07T03:20:00Z", "failed", { status: "revoked" }), // not active
      ],
      seller_photos: [
        { id: 1, created_at: "2026-12-07T03:05:00Z" },
        { id: 2, created_at: "2026-12-06T22:00:00Z" },
        { id: 3, created_at: "2026-12-05T01:00:00Z" },
      ],
    });
    const out = await pipelineSummary(db as never, ENV, NOW);
    expect(out.seller).toEqual({ finishedAt: "2026-12-07T03:40:00Z", status: "partial", sellers: 2, failedSellers: 0, newPhotos: 2 });
  });

  it("a run where a seller failed is failed overall; no run recorded is null", async () => {
    const failed = createReviewDb({ authorised_sellers: [seller("a", "2026-12-07T03:10:00Z", "ok"), seller("b", "2026-12-07T03:11:00Z", "failed")], seller_photos: [] });
    expect((await pipelineSummary(failed as never, ENV, NOW)).seller).toMatchObject({ status: "failed", failedSellers: 1, newPhotos: 0 });
    const none = createReviewDb({ authorised_sellers: [seller("a", null, null)] });
    expect((await pipelineSummary(none as never, ENV, NOW)).seller).toBeNull();
  });

  it("Pin & Pop: newest pin by id; quiet after 7 days", async () => {
    const db = createReviewDb({
      pins: [
        { pinhunt_id: "PHUK-10130001", catalogue_source: "pin_and_pop", created_at: "2026-12-06T02:00:00Z" },
        { pinhunt_id: "PHUK-10130583", catalogue_source: "pin_and_pop", created_at: "2026-12-06T02:00:05Z" },
        { pinhunt_id: "PHUK-99999999", catalogue_source: "pinhunt", created_at: "2026-12-07T02:00:00Z" },
      ],
    });
    expect((await pipelineSummary(db as never, ENV, NOW)).pinAndPop).toEqual({ highestPinhuntId: "PHUK-10130583", addedAt: "2026-12-06T02:00:05Z", health: "ok" });
    const later = Date.parse("2026-12-20T00:00:00Z");
    expect((await pipelineSummary(db as never, ENV, later)).pinAndPop?.health).toBe("quiet");
  });

  it("counts photos waiting with the review lanes, leaving out lanes switched off", async () => {
    const db = createReviewDb({ bulk_image_items: [], pin_images: [], board_scan_crops: [] });
    const on = await pipelineSummary(db as never, ENV, NOW);
    expect(on.waiting?.lanes.map((l) => l.key)).toEqual(["seller_matches", "contributed_photos", "board_photos"]);
    const off = await pipelineSummary(db as never, {} as NodeJS.ProcessEnv, NOW);
    expect(off.waiting?.lanes.map((l) => l.key)).toEqual(["contributed_photos"]);
  });

  it("one part failing leaves the others", async () => {
    const db = createReviewDb({ pins: [{ pinhunt_id: "PHUK-1", catalogue_source: "pin_and_pop", created_at: "2026-12-06T00:00:00Z" }] }, { failTables: ["authorised_sellers"] });
    const out = await pipelineSummary(db as never, ENV, NOW);
    expect(out.seller).toBeNull();
    expect(out.pinAndPop?.highestPinhuntId).toBe("PHUK-1");
    expect(out.waiting).not.toBeNull();
  });
});
