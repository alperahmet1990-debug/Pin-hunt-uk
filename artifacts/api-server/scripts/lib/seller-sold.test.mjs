// Authorised seller sold-listing history (Soldgraph). Soldgraph, Supabase and
// image downloads are all fakes: nothing leaves the process.
import { describe, expect, it } from "vitest";
import sharp from "sharp";
import {
  DEFAULT_SOLD_COUNTRIES, SOLD_MAX_PAGES, SoldSellerMismatchError, assertSoldEligible, ebayItemNumber, filterSellerRows,
  parseCountries, parseSoldRow, projectBackfill, runSoldPilot, runSoldSync, sampleResolution, soldDateOf, soldProvenance, soldSyncEnabled,
} from "./seller-sold.mjs";

const ON = { SOLDGRAPH_ENABLED: "true", SELLER_SOLD_SYNC_ENABLED: "true" };
const SELLER = {
  id: "S1", platform: "ebay", platform_username: "qualitypins4u", display_name: "QualityPins4U", status: "active", revoked_at: null,
  ebay_api_storage_cleared: true, soldgraph_cleared: true, allow_public_display: true, allow_modification: true, sold_sync_state: {},
};

const row = (n, over = {}) => ({
  id: String(100000000000 + n), title: `Disney Pin ${n} Stitch LE 500 pin`, image: `https://i.ebayimg.com/images/g/IMG${n}/s-l500.jpg`,
  link: `https://www.ebay.co.uk/itm/${100000000000 + n}`, sold_date: `2026-11-${String(28 - (n % 27)).padStart(2, "0")}`,
  seller_username: "QualityPins4U", displayed_price: { amount: 9.99, currency: "GBP" }, ...over,
});

/** Soldgraph's paging as the shared client returns it with maxPages: 1. */
function fakeClient(pages) {
  const calls = [];
  return {
    calls,
    async search(route, params) {
      calls.push({ route, params });
      const i = params.page ? Number(params.page) : 0;
      const rows = pages[i] ?? [];
      const next = i + 1 < pages.length ? { page: String(i + 1) } : undefined;
      return { rows, pages: 1, truncated: !!next, requestIds: [`req-${i}`], ...(next ? { next } : {}), responseKeys: { body: ["status", "result"], result: ["data", "next_page"] } };
    },
  };
}

/** The repository calls runSoldSync makes, in memory. */
function fakeDb({ items = [], photoKeys = [] } = {}) {
  const db = {
    items: [...items], photos: [], state: null, updates: [],
    async itemsByEbayNumber(_s, numbers) {
      return new Map(db.items.filter((i) => numbers.includes(i.ebay_item_id)).map((i) => [i.ebay_item_id, i]));
    },
    async knownImageKeys(_s, keys) { return new Set([...photoKeys, ...db.photos.map((p) => p.image_key)].filter((k) => keys.includes(k))); },
    async insertSoldItems(rows) {
      const ids = new Map();
      for (const r of rows) { const id = `I-${r.external_id}`; db.items.push({ ...r, id, ebay_item_id: r.external_id }); ids.set(r.external_id, id); }
      return ids;
    },
    async updateItem(id, patch) { db.updates.push([id, patch]); },
    async addPhotos(rows) { db.photos.push(...rows); return rows.length; },
    async saveSoldState(_s, state) { db.state = structuredClone(state); },
  };
  return db;
}

describe("Soldgraph sold rows", () => {
  it("reads the item number, title, image, sold date and seller, and drops price data", () => {
    const p = parseSoldRow(row(1));
    expect(p).toEqual({
      itemNumber: "100000000001", title: "Disney Pin 1 Stitch LE 500 pin", image: "https://i.ebayimg.com/images/g/IMG1/s-l500.jpg",
      link: "https://www.ebay.co.uk/itm/100000000001", soldAt: "2026-11-27T00:00:00.000Z", sellerUsername: "QualityPins4U",
    });
    expect(parseSoldRow({ title: "no id" })).toBeNull();
  });

  it("takes the item number from the link when the id isn't numeric, and the date from sold_date_text", () => {
    expect(ebayItemNumber({ id: "live-1", link: "https://www.ebay.co.uk/itm/Mickey-pin/256789012345?hash=x" })).toBe("256789012345");
    expect(soldDateOf({ sold_date: null, sold_date_text: "Sold 1 Oct 2026" })).toBe("2026-10-01T00:00:00.000Z");
    expect(soldDateOf({ sold_date: null, sold_date_text: "99-sept 99:99" })).toBeNull();
  });

  it("keeps only the authorised seller's rows, and stops when the filter wasn't applied", () => {
    const rows = [parseSoldRow(row(1)), parseSoldRow(row(2, { seller_username: "someone_else" })), parseSoldRow(row(3, { seller_username: undefined }))];
    expect(filterSellerRows(rows, "qualitypins4u")).toMatchObject({ mismatched: 1, noSeller: 1 });
    expect(() => filterSellerRows([rows[1]], "qualitypins4u")).toThrow(SoldSellerMismatchError);
  });

  it("reports other sellers as a count, never their usernames", () => {
    const err = (() => { try { filterSellerRows([parseSoldRow(row(2, { seller_username: "someone_else" }))], "qualitypins4u"); } catch (e) { return e; } })();
    expect(err).toBeInstanceOf(SoldSellerMismatchError);
    expect(err.message).not.toContain("someone_else");
    expect(err.message).toContain("1 other seller");
  });

  it("validates countries (eight eBay marketplaces), default uk and us", () => {
    expect(parseCountries()).toEqual(DEFAULT_SOLD_COUNTRIES);
    expect(parseCountries("UK, de,uk")).toEqual(["uk", "de"]);
    expect(() => parseCountries("uk,zz")).toThrow(/Unknown Soldgraph country: zz/);
  });

  it("records provenance per country without losing earlier sightings", () => {
    const first = soldProvenance(null, { country: "uk", requestId: "r1", now: "2026-11-30T10:00:00Z" });
    const again = soldProvenance(first, { country: "us", requestId: "r2", now: "2026-12-01T10:00:00Z" });
    expect(again.soldgraph).toMatchObject({ provider: "soldgraph", route: "/v1/ebay/sold", countries: ["uk", "us"], first_seen_at: "2026-11-30T10:00:00Z", last_seen_at: "2026-12-01T10:00:00Z", request_ids: ["r1", "r2"] });
  });
});

describe("who can be synced", () => {
  it("refuses direct suppliers (BALELE), inactive sellers, and keeping data without both marketplace reviews", () => {
    expect(() => assertSoldEligible({ ...SELLER, platform: "direct", platform_username: "balele" }, { apply: false })).toThrow(/direct supplier/);
    expect(() => assertSoldEligible({ ...SELLER, status: "suspended" }, { apply: false })).toThrow(/suspended/);
    expect(() => assertSoldEligible({ ...SELLER, soldgraph_cleared: false }, { apply: true })).toThrow(/soldgraph_cleared/);
    expect(() => assertSoldEligible({ ...SELLER, ebay_api_storage_cleared: false }, { apply: true })).toThrow(/ebay_api_storage_cleared/);
    expect(() => assertSoldEligible({ ...SELLER, soldgraph_cleared: false }, { apply: false })).not.toThrow(); // counting only
  });

  it("needs both kill switches on", () => {
    expect(soldSyncEnabled(ON)).toBe(true);
    expect(soldSyncEnabled({ SOLDGRAPH_ENABLED: "true" })).toBe(false);
  });
});

describe("sold-sync", () => {
  const page0 = [row(1), row(2), row(3)];
  const page1 = [row(4), row(5)];

  it("stops when a page has rows but none it can use, instead of paying for more pages", async () => {
    const client = fakeClient([[{ unexpected: "shape" }, { also: "wrong" }], page1]);
    const db = fakeDb();
    const stats = await runSoldSync({ client, db, seller: SELLER, countries: ["uk"], mode: "backfill", maxCredits: 5, apply: true, env: ON });
    expect(stats.stoppedBy).toBe("unusable_rows");
    expect(client.calls).toHaveLength(1);
    expect(db.items).toHaveLength(0);
  });

  it("backfills page by page, resumably, with the seller filter and 200 rows a page", async () => {
    const client = fakeClient([page0, page1]);
    const db = fakeDb();
    const stats = await runSoldSync({ client, db, seller: SELLER, countries: ["uk"], mode: "backfill", maxCredits: 1, apply: true, env: ON });
    expect(client.calls[0]).toEqual({ route: "ebay/sold", params: { seller: "qualitypins4u", sort: "recently_sold", count: 200, country: "uk" } });
    expect(stats).toMatchObject({ creditsUsed: 1, stoppedBy: "credit_cap" });
    expect(db.state.uk).toMatchObject({ next_page: "1", pages_total: 1 });
    expect(db.items).toHaveLength(3);
    expect(db.items[0]).toMatchObject({ source: "ebay_ended", external_id: "100000000001", listing_state: "ended", sold_at: "2026-11-27T00:00:00.000Z", edition_size: 500 });
    expect(db.photos[0]).toMatchObject({ position: 0, image_key: "ebay:IMG1", source_url: "https://i.ebayimg.com/images/g/IMG1/s-l1600.jpg" });

    // A second run resumes at page 1 and finishes; the newest sale becomes the incremental checkpoint.
    const again = await runSoldSync({ client, db, seller: { ...SELLER, sold_sync_state: db.state }, countries: ["uk"], mode: "backfill", maxCredits: 5, apply: true, env: ON });
    expect(client.calls[1].params.page).toBe("1");
    expect(again.countries.uk).toMatchObject({ finished: true, newListings: 2 });
    expect(db.state.uk).toMatchObject({ backfill_done: true, next_page: null, newest_sold_at: "2026-11-27T00:00:00.000Z" });

    // A finished backfill isn't repeated.
    const third = await runSoldSync({ client, db, seller: { ...SELLER, sold_sync_state: db.state }, countries: ["uk"], mode: "backfill", maxCredits: 5, apply: true, env: ON });
    expect(third.creditsUsed).toBe(0);
  });

  it("de-duplicates against active listings, other marketplaces and known photos", async () => {
    const active = { id: "A1", source: "ebay_active", ebay_item_id: "100000000001", provenance: {}, ended_at: null, sold_at: null };
    const db = fakeDb({ items: [active], photoKeys: ["ebay:IMG2"] });
    const client = fakeClient([[row(1), row(2), row(3), row(3)]]);
    const stats = await runSoldSync({ client, db, seller: SELLER, countries: ["uk"], mode: "backfill", maxCredits: 5, apply: true, env: ON });
    expect(stats.countries.uk).toMatchObject({ kept: 4, alreadyActive: 1, newListings: 2, repeatedInRun: 1, duplicateImages: 2, newPhotos: 2 });
    // The active listing is marked sold, not duplicated.
    expect(db.updates[0]).toEqual(["A1", expect.objectContaining({ listing_state: "ended", sold_at: "2026-11-27T00:00:00.000Z" })]);
    expect(db.items.filter((i) => i.ebay_item_id === "100000000001")).toHaveLength(1);

    // The same listing in a second marketplace is the same row.
    const us = await runSoldSync({ client: fakeClient([[row(3)]]), db, seller: SELLER, countries: ["us"], mode: "backfill", maxCredits: 5, apply: true, env: ON });
    expect(us.countries.us).toMatchObject({ alreadySold: 1, newListings: 0, duplicateImages: 1 });
  });

  it("incremental: stops at the checkpoint and only then moves it forward", async () => {
    const seller = { ...SELLER, sold_sync_state: { uk: { newest_sold_at: "2026-11-25T00:00:00.000Z", backfill_done: true } } };
    const newer = [row(1, { sold_date: "2026-11-29" }), row(2, { sold_date: "2026-11-28" })];
    const older = [row(3, { sold_date: "2026-11-24" }), row(4, { sold_date: "2026-11-20" })];
    const client = fakeClient([newer, older, [row(9)]]);
    const db = fakeDb();
    const stats = await runSoldSync({ client, db, seller, countries: ["uk"], mode: "incremental", maxCredits: 10, apply: true, env: ON });
    expect(client.calls).toHaveLength(2); // never reads past the checkpoint page
    expect(stats.countries.uk.reachedCheckpoint).toBe(true);
    expect(db.state.uk.newest_sold_at).toBe("2026-11-29T00:00:00.000Z");

    // A run stopped by the credit cap before reaching the checkpoint leaves it where it was.
    const db2 = fakeDb();
    await runSoldSync({ client: fakeClient([newer, older]), db: db2, seller, countries: ["uk"], mode: "incremental", maxCredits: 1, apply: true, env: ON });
    expect(db2.state.uk.newest_sold_at).toBe("2026-11-25T00:00:00.000Z");
  });

  it("dry run reads but writes nothing; the kill switch stops before any call", async () => {
    const db = fakeDb();
    const client = fakeClient([[row(1)]]);
    const dry = await runSoldSync({ client, db, seller: { ...SELLER, soldgraph_cleared: false }, countries: ["uk"], mode: "backfill", maxCredits: 2, apply: false, env: ON });
    expect(dry.countries.uk.newListings).toBe(1);
    expect(db.items).toHaveLength(0);
    expect(db.state).toBeNull();

    const off = fakeClient([[row(1)]]);
    const stopped = await runSoldSync({ client: off, db, seller: SELLER, countries: ["uk"], mode: "backfill", maxCredits: 2, apply: true, env: { SOLDGRAPH_ENABLED: "true" } });
    expect(stopped.stoppedBy).toBe("kill_switch");
    expect(off.calls).toHaveLength(0);
  });

  it("needs --max-credits, and stops a backfill at Soldgraph's 100-page cap", async () => {
    await expect(runSoldSync({ client: fakeClient([]), db: fakeDb(), seller: SELLER, countries: ["uk"], mode: "backfill", apply: false, env: ON })).rejects.toThrow(/--max-credits/);
    const seller = { ...SELLER, sold_sync_state: { uk: { pages_total: SOLD_MAX_PAGES, next_page: "100" } } };
    const client = fakeClient([[row(1)]]);
    const stats = await runSoldSync({ client, db: fakeDb(), seller, countries: ["uk"], mode: "backfill", maxCredits: 5, apply: true, env: ON });
    expect(client.calls).toHaveLength(0);
    expect(stats.countries.uk.hitPageCap).toBe(true);
  });

  it("a page from another seller stops the run and keeps nothing", async () => {
    const db = fakeDb();
    await expect(runSoldSync({ client: fakeClient([[row(1, { seller_username: "intruder" })]]), db, seller: SELLER, countries: ["uk"], mode: "backfill", maxCredits: 2, apply: true, env: ON }))
      .rejects.toThrow(SoldSellerMismatchError);
    expect(db.items).toHaveLength(0);
  });
});

describe("pilot report helpers", () => {
  it("projects a full backfill from the pilot's pages and date span", () => {
    const sync = { countries: { uk: { pages: 2, rows: 400, kept: 400, newListings: 300, next: "2", finished: false, oldestSoldAt: "2026-11-15T00:00:00Z", newestSoldAt: "2026-11-30T00:00:00Z" } } };
    const out = projectBackfill(sync, { checked: 100, missing_image: 40, possible_new_pin: 10, has_image: 30, ambiguous: 15, not_a_pin: 5 });
    expect(out.perCountry.uk).toMatchObject({ estimatedPages: 12, estimatedRows: 2400, creditsForBackfill: 12, estimatedNewListings: 1800 });
    expect(out.totals.coverage).toMatchObject({ pinsThatCouldGainAPhoto: 720, possibleNewPins: 180, alreadyPhotographed: 540 });
  });

  it("measures photo resolution from a sample, in memory", async () => {
    const big = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: "#888" } }).jpeg().toBuffer();
    const r = await sampleResolution({ urls: ["https://i.ebayimg.com/images/g/A/s-l1600.jpg", "https://i.ebayimg.com/images/g/B/s-l1600.jpg"], fetchImage: async (u) => { if (u.includes("/B/")) throw new Error("404"); return big; }, sharp });
    expect(r).toMatchObject({ sampled: 1, failed: 1, minShortSide: 1200, sizes: ["1600x1200"] });
  });
});

describe("sold-pilot", () => {
  it("stores a small backfill, runs precheck, samples photos and reports, without AI or Pixian", async () => {
    const db = fakeDb({ items: [{ id: "A1", source: "ebay_active", ebay_item_id: "100000000001", provenance: {} }] });
    db.soldItemChecks = async () => ({ checked: 3, missing_image: 1, has_image: 1, possible_new_pin: 1 });
    db.soldPhotoUrls = async () => ["https://i.ebayimg.com/images/g/IMG2/s-l1600.jpg"];
    const big = await sharp({ create: { width: 1600, height: 1600, channels: 3, background: "#888" } }).jpeg().toBuffer();
    let prechecked = 0;
    let precheckScope;
    const report = await runSoldPilot({
      client: fakeClient([[row(1), row(2), row(3, { image: null })], [row(4)]]), db, seller: SELLER, countries: ["uk"],
      maxCredits: 1, maxPagesPerCountry: 2, sample: 5, precheck: async (scope) => { prechecked++; precheckScope = scope; return { checked: 3 }; },
      fetchImage: async () => big, sharp, env: ON,
    });
    expect(prechecked).toBe(1);
    // Only what the pilot brought in: sold listings written since the pilot started.
    expect(precheckScope).toEqual({ soldSince: report.startedAt });
    expect(report.listings).toMatchObject({ rowsReturned: 3, authorisedSellerRows: 3, newListings: 2 });
    expect(report.images).toMatchObject({ withImagePct: 66.7, resolution: { sampled: 1, minShortSide: 1600 } });
    expect(report.duplicates.alreadyActiveListingPct).toBe(33.3);
    expect(report.catalogue.strongMatchPct).toBe(66.7);
    expect(report.api).toMatchObject({ creditsUsed: 1, stoppedBy: "credit_cap" });
    expect(report.api.rowKeys).toContain("seller_username");
    expect(report.matchingAccuracy).toMatch(/Accuracy check/);
  });

  it("refuses a seller that isn't cleared for keeping sold listings", async () => {
    await expect(runSoldPilot({ client: fakeClient([]), db: fakeDb(), seller: { ...SELLER, soldgraph_cleared: false }, countries: ["uk"], maxCredits: 2, precheck: async () => ({}), env: ON }))
      .rejects.toThrow(/soldgraph_cleared/);
  });
});

describe("sold command options", () => {
  it("needs --max-credits, validates --mode, and allows --all-enabled without --seller", async () => {
    const { parseArgs } = await import("./seller-images.mjs");
    expect(() => parseArgs(["sold-sync", "--seller", "dream499"])).toThrow(/max-credits/);
    expect(() => parseArgs(["sold-pilot", "--seller", "dream499"])).toThrow(/max-credits/);
    expect(() => parseArgs(["sold-sync", "--seller", "dream499", "--max-credits", "5", "--mode", "all"])).toThrow(/backfill or incremental/);
    expect(() => parseArgs(["sold-sync", "--max-credits", "5"])).toThrow(/--seller/);
    expect(parseArgs(["sold-sync", "--all-enabled", "--max-credits", "20", "--mode", "incremental"])).toMatchObject({ allEnabled: true, maxCredits: 20 });
    expect(() => parseArgs(["sold-sync", "--seller", "dream499", "--max-credits", "5000"])).toThrow();
    expect(parseArgs(["sold-probe", "--seller", "dream499", "--countries", "uk,fr"])).toMatchObject({ countries: "uk,fr" });
  });
});

describe("image hosts", () => {
  it("accepts sold-row photos only from eBay's picture server, and samples only those", async () => {
    expect(parseSoldRow(row(1, { image: "https://evil.example/x.jpg" })).image).toBeNull();
    expect(parseSoldRow(row(1, { image: "http://i.ebayimg.com/images/g/A/s-l500.jpg" })).image).toBeNull();
    expect(parseSoldRow(row(1)).image).toMatch(/^https:\/\/i\.ebayimg\.com\//);
    let fetched = 0;
    const out = await sampleResolution({ urls: ["https://evil.example/x.jpg"], fetchImage: async () => { fetched++; return Buffer.alloc(0); }, sharp, limit: 5 });
    expect(fetched).toBe(0);
    expect(out).toMatchObject({ sampled: 0, failed: 1 });
  });
});

describe("upstream values", () => {
  it("keeps only https eBay listing links, and never upstream error text", async () => {
    expect(parseSoldRow(row(1, { link: "javascript:alert(1)" })).link).toBe("https://www.ebay.co.uk/itm/100000000001");
    expect(parseSoldRow(row(1, { link: "https://www.ebay.com/itm/100000000001" })).link).toBe("https://www.ebay.com/itm/100000000001");
    const failing = { async search() { const e = new Error("boom https://x.example/?token=SECRET"); e.name = "SoldgraphHttpError"; e.status = 429; e.code = "rate_limited"; throw e; } };
    const stats = await runSoldSync({ client: failing, db: fakeDb(), seller: SELLER, countries: ["uk"], mode: "backfill", maxCredits: 2, apply: true, env: ON });
    expect(stats.stoppedBy).toBe("SoldgraphHttpError: http_429: rate_limited");
  });
});

describe("logs", () => {
  it("names no other seller when the seller filter wasn't applied", () => {
    const rows = [parseSoldRow(row(1, { seller_username: "someoneelse99" }))];
    let err;
    try { filterSellerRows(rows, "qualitypins4u"); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(SoldSellerMismatchError);
    expect(err.message).not.toContain("someoneelse99");
    expect(err.message).toMatch(/1 other seller\(s\)/);
  });
});

describe("sold rows reach the existing pipeline", () => {
  // precheck, store-photos and queue select by seller and status, never by source or
  // listing state, so 'ebay_ended' rows flow through them like active ones. Only
  // `details` (eBay getItem) is limited to active listings.
  it("the repository queries for precheck, store-photos and queue don't filter on source or listing state", async () => {
    const fs = await import("node:fs");
    const cli = fs.readFileSync(new URL("../seller-images.mjs", import.meta.url), "utf8");
    const body = (name) => {
      const start = cli.indexOf(`async ${name}(`);
      expect(start, name).toBeGreaterThan(-1);
      return cli.slice(start, cli.indexOf("\n    },", start));
    };
    for (const name of ["itemsToPrecheck", "photosToStore", "photosToQueue"]) {
      expect(body(name), name).not.toMatch(/"source"|listing_state/);
    }
    expect(body("itemsNeedingDetails")).toMatch(/eq\("source", "ebay_active"\)/);
  });
});

