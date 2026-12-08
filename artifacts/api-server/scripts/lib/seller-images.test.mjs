// Authorised seller images. eBay, Supabase and storage are all fakes here:
// nothing leaves the process.
import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import {
  CallBudgetError, aspectsToSpecifics, refreshedHint, runDetails, runVariations, groupsToExpand, varyingAspects, variationGroupId, variationToItem, assertEligible, buildHint, createEbayClient, dhash, ebayImageKey,
  editionSizeFrom, extractAttributes, hamming, hiResUrl, htmlToText, itemImageUrls, looksLikeMultiPinListing,
  parseArgs, parseCsv, pinNameFromTitle, planFileImport, runDiscover, runImportFiles, runProbe, runQueue,
  imagesSignature, pinVerdict, runStorePhotos, soldgraphSellerSupport, summaryToItem, walkListings,
  SellerFilterError, assertSellerPage, classifyCatalogueMatch, ebayUsernameProblem, isApprovedCatalogueImage, precheckTokens, runPrecheck, usernameCheck,
  listingKey, prematchItem, scoreCandidate, draftFromItem, runDrafts, sellerCredit,
} from "./seller-images.mjs";

const SELLER = {
  id: "S1", platform: "ebay", platform_username: "disneypinlocators23", display_name: "DisneyPinLocators23",
  status: "active", revoked_at: null, permission_basis: "written_permission", permission_evidence: "eBay message, held by maintainer",
  allow_public_display: true, allow_modification: true, ebay_api_storage_cleared: false,
};

const img = (key, size = 500) => `https://i.ebayimg.com/images/g/${key}/s-l${size}.jpg`;
const summary = (n, extra = {}) => ({
  itemId: `v1|${n}|0`, title: `Stitch pin ${n}`, itemWebUrl: `https://www.ebay.co.uk/itm/${n}`,
  image: { imageUrl: img(`K${n}`) }, price: { value: "9.99", currency: "GBP" }, ...extra,
});

/** A fake Browse API: `total` listings in category "1", optionally split into child categories. */
function fakeBrowse({ total, children = null }) {
  const calls = [];
  const all = Array.from({ length: total }, (_, i) => summary(i + 1));
  const inCat = (cat) => (cat === "1" || !children ? all : all.filter((_, i) => children[i % children.length] === cat));
  return {
    calls,
    get calls_() { return calls.length; },
    client(maxCalls) {
      let used = 0;
      const spend = () => { if (used >= maxCalls) throw new CallBudgetError(maxCalls); used++; };
      return {
        get calls() { return used; },
        async searchSeller({ categoryId, limit = 200, offset = 0, refinements }) {
          spend(); calls.push({ categoryId, offset, limit });
          const list = inCat(categoryId);
          return {
            total: list.length,
            itemSummaries: list.slice(offset, offset + limit),
            ...(refinements && children && categoryId === "1"
              ? { refinement: { categoryDistributions: children.map((c) => ({ categoryId: c, categoryName: `Cat ${c}`, matchCount: inCat(c).length })) } }
              : {}),
          };
        },
        async getItems(ids) {
          spend();
          return { items: ids.map((id) => ({ itemId: id, title: "Stitch LE 500 Disneyland Paris pin", image: { imageUrl: img("A") }, additionalImages: [{ imageUrl: img("B") }, { imageUrl: img("A", 1600) }], localizedAspects: [{ name: "Character", value: "Stitch" }], description: "<p>Hi</p>" })) };
        },
        async getItem(id) { spend(); return { itemId: id, description: "<p>Lovely <b>pin</b></p>", image: { imageUrl: img("A") }, localizedAspects: [] }; },
      };
    },
  };
}

describe("parseArgs", () => {
  it("--only takes known precheck results and passes them through", () => {
    expect(parseArgs(["queue", "--seller", "x", "--limit", "5", "--only", "missing_image, ambiguous"]).only).toEqual(["missing_image", "ambiguous"]);
    expect(() => parseArgs(["queue", "--seller", "x", "--limit", "5", "--only", "nonsense"])).toThrow(/--only takes precheck results/);
    expect(() => parseArgs(["queue", "--seller", "x", "--limit", "5", "--only"])).toThrow(/needs a value/);
  });

  it("needs a seller, limits on writes, and rejects unknown options", () => {
    expect(() => parseArgs(["probe"])).toThrow(/--seller/);
    expect(parseArgs(["probe-soldgraph"]).command).toBe("probe-soldgraph");
    expect(() => parseArgs(["queue", "--seller", "x"])).toThrow(/--limit/);
    expect(() => parseArgs(["queue", "--seller", "x", "--limit", "501"])).toThrow(/at most 500/);
    expect(() => parseArgs(["discover", "--seller", "x", "--max-calls", "5000"])).toThrow(/1 to 1000/);
    expect(() => parseArgs(["status", "--seller", "x", "--bogus"])).toThrow(/Unknown option/);
    expect(parseArgs(["queue", "--seller", "x", "--limit", "50", "--positions", "0,1", "--apply"]))
      .toMatchObject({ limit: 50, positions: [0, 1], apply: true });
    expect(() => parseArgs(["queue", "--seller", "x", "--limit", "5", "--positions", "-1"])).toThrow(/positions/);
  });
});

describe("eBay client", () => {
  it("stops at the call budget before calling eBay again, and never logs the secret", async () => {
    const fetchImpl = vi.fn(async (url) => ({
      ok: true, status: 200,
      json: async () => (String(url).includes("oauth2") ? { access_token: "T", expires_in: 7200 } : { total: 0 }),
    }));
    const logs = [];
    const ebay = createEbayClient({ clientId: "id", clientSecret: "SECRET", fetchImpl, maxCalls: 2, log: (m) => logs.push(m) });
    await ebay.searchSeller({ seller: "s", marketplace: "EBAY_GB", categoryId: "1" });
    await ebay.getItem("v1|1|0", "EBAY_GB");
    await expect(ebay.getItems(["a"], "EBAY_GB")).rejects.toBeInstanceOf(CallBudgetError);
    expect(fetchImpl).toHaveBeenCalledTimes(3); // token + 2 Browse calls
    const searchUrl = new URL(fetchImpl.mock.calls[1][0]);
    expect(searchUrl.pathname).toBe("/buy/browse/v1/item_summary/search");
    expect(searchUrl.searchParams.get("filter")).toBe("sellers:{s}");
    expect(searchUrl.searchParams.get("category_ids")).toBe("1");
    expect(logs.join(" ")).not.toContain("SECRET");
  });

  it("can search only listings started since a checkpoint, newest first (incremental sync seam)", async () => {
    const fetchImpl = vi.fn(async (url) => ({
      ok: true, status: 200,
      json: async () => (String(url).includes("oauth2") ? { access_token: "T", expires_in: 7200 } : { total: 0 }),
    }));
    const ebay = createEbayClient({ clientId: "id", clientSecret: "s", fetchImpl, maxCalls: 1 });
    await ebay.searchSeller({ seller: "s", marketplace: "EBAY_GB", categoryId: "1", startedFrom: "2026-11-28T00:00:00Z", sort: "newlyListed" });
    const u = new URL(fetchImpl.mock.calls[1][0]);
    expect(u.searchParams.get("filter")).toBe("sellers:{s},itemStartDate:[2026-11-28T00:00:00.000Z..]");
    expect(u.searchParams.get("sort")).toBe("newlyListed");
  });
});

describe("listing helpers", () => {
  it("keys, sizes and de-duplicates eBay pictures", () => {
    expect(ebayImageKey(img("abc"))).toBe("ebay:abc");
    expect(ebayImageKey("https://x.test/a/s-l500.jpg")).toBe(ebayImageKey("https://x.test/a/s-l1600.jpg"));
    expect(hiResUrl(img("abc"))).toBe(img("abc", 1600));
    expect(itemImageUrls({ image: { imageUrl: img("A") }, additionalImages: [{ imageUrl: img("A", 1600) }, { imageUrl: img("B") }] }))
      .toEqual([img("A"), img("B")]);
    expect(aspectsToSpecifics([{ name: "Character", value: "Stitch" }, { name: "Character", value: "Stitch" }, { name: "", value: "x" }]))
      .toEqual({ Character: ["Stitch"] });
    expect(htmlToText("<style>x{}</style><p>Hello&nbsp;<b>pin</b></p><script>alert(1)</script>")).toBe("Hello pin");
  });

  it("extracts attributes from item specifics first, then the title", () => {
    const a = extractAttributes({
      title: "Disney DLP Stitch Surfing LE 500 Pin 2019",
      specifics: { Character: ["Stitch, Lilo"], Brand: ["Disney"], "Year Manufactured": ["2018"], Set: ["Summer Fun"], Edition: ["N/A"] },
    });
    expect(a).toMatchObject({
      characters: ["Stitch", "Lilo"], manufacturer: "Disney", release_year: 2018, set_name: "Summer Fun",
      release_location: "Disneyland Paris", edition_type: "Limited Edition", edition_size: 500, extractor_version: 4,
    });
    expect(a.pin_name).toBe("Stitch Surfing");
    expect(editionSizeFrom("Limited Edition of 1,500")).toBe(1500);
    expect(editionSizeFrom("Mickey 3000 LE")).toBe(3000);
    expect(editionSizeFrom("Mickey pin")).toBeNull();
    expect(pinNameFromTitle("Walt Disney World WDW Hatbox Ghost LR pin")).toBe("Hatbox Ghost");
    // The two pilot listings that matched badly.
    expect(extractAttributes({ title: "Disney Auctions 2005 Fantasia White Centaurette LE 250 pin" }))
      .toMatchObject({ pin_name: "Fantasia White Centaurette", release_year: 2005, edition_size: 250 });
    expect(extractAttributes({ title: "Disney 2026 DSSH Duos Little Mermaid LE 400 pin set" }))
      .toMatchObject({ release_location: "Disney Studio Store Hollywood", release_year: 2026, edition_size: 400 });
    expect(extractAttributes({ title: "Disney DEC 2020 Mulan Portraits Mushu and Ancestors LE 250 pin" }))
      .toMatchObject({ release_location: "Disney Employee Center", release_year: 2020, edition_size: 250, pin_name: "Mulan Portraits Mushu and Ancestors" });
    expect(extractAttributes({ title: "Mickey Dec 2019 advent pin" }).release_location).toBeNull(); // "Dec" the month isn't DEC
  });

  it("recognises multi-pin listings", () => {
    for (const t of ["Job lot 20 Disney pins", "Choose your pin Stitch", "Set of 4 mystery pins", "Bundle x5", "Disney 2026 DSSH Duos Little Mermaid LE 400 pin set"]) expect(looksLikeMultiPinListing(t)).toBe(true);
    expect(looksLikeMultiPinListing("Stitch LE 500 pin")).toBe(false);
  });

  it("builds a matcher hint from the item", () => {
    expect(buildHint({ title: "T", characters: ["Stitch"], pin_name: "Stitch Surfing", edition_size: 500, release_location: "Disneyland Paris", set_name: "Summer", series: "Summer" }))
      .toEqual({ title: "T", characters: ["Stitch"], keywords: ["Stitch Surfing", "LE 500", "Disneyland Paris"], sets: ["Summer"], terms: ["Stitch Surfing"], editionSize: 500, skipIfPinHasImage: true });
  });
});

describe("pin filter", () => {
  it("keeps pins and sets aside ornaments and other products", () => {
    expect(pinVerdict({ title: "Disney Stitch LE 500 pin", category: "Pins" }).pin).toBe(true);
    expect(pinVerdict({ title: "Christmas ornament pin Mickey", category: "Pins & Badges" }).pin).toBe(true); // a pin category wins
    expect(pinVerdict({ title: "Disneyland Paris Mickey Christmas tree ornament", category: "Christmas" }).pin).toBe(false);
    expect(pinVerdict({ title: "Mickey bauble decoration", category: "" }).pin).toBe(false);
    expect(pinVerdict({ title: "Minnie Christmas pin 2019", category: "Christmas" }).pin).toBe(true); // pin title in a seasonal category
    expect(pinVerdict({ title: "Stitch figurine with pin", category: "" }).pin).toBe(false);
    expect(pinVerdict({ title: "Hatbox Ghost LR badge", category: null }).pin).toBe(true);
    expect(pinVerdict({ title: "Haunted Mansion lanyard medal", category: "" })).toMatchObject({ pin: false, reason: "the title doesn't say pin" });
    // This seller's real categories (29 Nov 2026).
    expect(pinVerdict({ title: "Disney Mickey embroidered iron on patch", category: "Other Disney Pins & Patches" }).pin).toBe(false);
    expect(pinVerdict({ title: "Disney Hatbox Ghost LE 300", category: "Other Disney Pins & Patches" }).pin).toBe(true);
    expect(pinVerdict({ title: "Jack Skellington LE 500 pin", category: "Nightmare Before Christmas" }).pin).toBe(true);
    expect(pinVerdict({ title: "Jack Skellington figure", category: "Nightmare Before Christmas" }).pin).toBe(false);
    expect(pinVerdict({ title: "Stitch Pin Trading Card", category: "Trading Card Singles" }).pin).toBe(true); // says pin, names nothing else: reviewer decides
    expect(pinVerdict({ title: "Kingdom Hearts card holo", category: "Trading Card Singles" }).pin).toBe(false);
    expect(pinVerdict({ title: "Stitch LE 1000 pin", category: "Lilo & Stitch" }).pin).toBe(true);
    expect(pinVerdict({ title: "Mickey glass tree ornament", category: "Other Decorative Collectibles" }).pin).toBe(false);
  });

  it("store-photos sets aside non-pins without downloading them, and still fills the limit", async () => {
    const rows = [
      { id: "a", source_url: img("A", 1600), position: 0, item: { title: "Mickey tree ornament", category: "Christmas" } },
      { id: "b", source_url: img("B", 1600), position: 0, item: { title: "Stitch pin", category: "Pins" } },
      { id: "c", source_url: img("C", 1600), position: 0, item: { title: "Goofy pin", category: "Pins" } },
    ];
    const updates = [];
    const db = {
      photosToStore: vi.fn(async () => rows),
      knownHashes: vi.fn(async () => []),
      updatePhoto: vi.fn(async (id, patch) => updates.push([id, patch])),
    };
    const fetchImage = vi.fn(async () => { throw new Error("offline"); });
    const stats = await runStorePhotos({ db, storage: {}, sharp, fetchImage, seller: { ...SELLER, ebay_api_storage_cleared: true }, positions: [0], limit: 2, apply: true });
    expect(stats).toMatchObject({ selected: 2, setAsideNotPins: 1, failed: 2 });
    expect(fetchImage.mock.calls.map((c) => c[0])).toEqual([img("B", 1600), img("C", 1600)]);
    expect(updates[0]).toEqual(["a", { status: "rejected", error: "not a pin: title names another product (ornament)" }]);
  });
});

describe("hashing", () => {
  it("gives the same photo resized a near-identical hash and a different photo a distant one", async () => {
    const gradient = await sharp(Buffer.from(Array.from({ length: 64 * 64 * 3 }, (_, i) => (i % 192) + (Math.floor(i / 192) % 64))), { raw: { width: 64, height: 64, channels: 3 } }).jpeg().toBuffer();
    const smaller = await sharp(gradient).resize(32, 32).jpeg({ quality: 60 }).toBuffer();
    const other = await sharp(gradient).flop().jpeg().toBuffer();
    const [a, b, c] = await Promise.all([dhash(gradient, sharp), dhash(smaller, sharp), dhash(other, sharp)]);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(hamming(a, b)).toBeLessThanOrEqual(6);
    expect(hamming(a, c)).toBeGreaterThan(6);
  });
});

describe("permission gates", () => {
  it("separates the seller's permission from eBay's API terms", () => {
    expect(() => assertEligible(null, "upload")).toThrow(/register/);
    expect(() => assertEligible({ ...SELLER, status: "suspended" }, "upload")).toThrow(/suspended/);
    expect(() => assertEligible({ ...SELLER, revoked_at: "2026-11-01" }, "upload")).toThrow(/revoked/);
    expect(() => assertEligible(SELLER, "ebay_store")).toThrow(/eBay API License Agreement/);
    expect(() => assertEligible({ ...SELLER, ebay_api_storage_cleared: true }, "ebay_store")).not.toThrow();
    expect(() => assertEligible(SELLER, "upload")).not.toThrow();
    expect(() => assertEligible({ ...SELLER, allow_modification: false }, "queue")).toThrow(/modification/);
  });
});

describe("probe", () => {
  it("uses 4 Browse calls and reports totals, gallery and specifics without storing anything", async () => {
    const browse = fakeBrowse({ total: 450 });
    const report = await runProbe({ ebay: browse.client(5), seller: "disneypinlocators23" });
    expect(report.callsUsed).toBe(4);
    expect(report.marketplaces.EBAY_GB).toMatchObject({ total: 450, needsPartition: false });
    expect(report.sample.summaries).toBe(200);
    expect(report.sample.getItems).toMatchObject({ returned: 20, photosPerListing: { min: 2, max: 2 }, withItemSpecifics: 20, withDescription: 20 });
    expect(report.sample.getItem.descriptionChars).toBe("Lovely pin".length);
    expect(report.limits).toMatchObject({ discoverCallsNeeded: 3, detailCallsNeeded: 23 });
    expect(report.limits.soldListings).toMatch(/active listings only/);
  });
});

describe("Soldgraph spec check", () => {
  it("reports whether any eBay route takes a seller parameter", () => {
    const spec = {
      paths: {
        "/ebay/sold": { get: { parameters: [{ name: "q" }, { name: "country" }, { name: "item_location" }] } },
        "/vinted/listings": { get: { parameters: [{ name: "seller" }] } },
      },
    };
    expect(soldgraphSellerSupport(spec)).toMatchObject({ sellerFilterSupported: false, routes: [{ route: "GET /ebay/sold", sellerParams: [] }] });
    spec.paths["/ebay/listings"] = { get: { parameters: [{ name: "q" }, { name: "seller_username" }] } };
    expect(soldgraphSellerSupport(spec).sellerFilterSupported).toBe(true);
  });
});

describe("discover", () => {
  it("only counts until the eBay API-terms review is recorded", async () => {
    const browse = fakeBrowse({ total: 450 });
    const db = { upsertItems: vi.fn(), addPhotos: vi.fn() };
    const stats = await runDiscover({ ebay: browse.client(10), db, seller: SELLER, marketplace: "EBAY_GB", categories: ["1"], apply: false });
    expect(stats).toMatchObject({ listings: 450, photosFound: 450, kept: false, callsUsed: 3 });
    expect(db.upsertItems).not.toHaveBeenCalled();
    await expect(runDiscover({ ebay: browse.client(10), db, seller: SELLER, marketplace: "EBAY_GB", categories: ["1"], apply: true }))
      .rejects.toThrow(/eBay API License Agreement/);
  });

  it("splits past eBay's 10,000-result cap by category and stops at the call budget", async () => {
    const browse = fakeBrowse({ total: 10_400, children: ["10", "20"] });
    const pages = [];
    for await (const p of walkListings({ ebay: browse.client(200), seller: "s", marketplace: "EBAY_GB", categories: ["1"] })) pages.push(p);
    expect(pages.reduce((n, p) => n + p.page.itemSummaries.length, 0)).toBe(10_400);
    expect(new Set(pages.map((p) => p.categoryId))).toEqual(new Set(["10", "20"]));

    const db = {
      upsertItems: vi.fn(async (rows) => new Map(rows.map((r) => [r.external_id, { itemId: `I-${r.external_id}`, created: true }]))),
      addPhotos: vi.fn(async (rows) => rows.length),
    };
    const stats = await runDiscover({ ebay: fakeBrowse({ total: 1000 }).client(2), db, seller: { ...SELLER, ebay_api_storage_cleared: true }, marketplace: "EBAY_GB", categories: ["1"], apply: true });
    expect(stats).toMatchObject({ listings: 400, newListings: 400, kept: true, callsUsed: 2 });
    expect(stats.stoppedEarly).toMatch(/budget/);
    expect(db.addPhotos.mock.calls[0][0][0]).toMatchObject({ seller_id: "S1", position: 0, image_key: "ebay:K1", source_url: img("K1", 1600) });
    expect(db.upsertItems).toHaveBeenCalledTimes(2); // one save per page
    expect(db.addPhotos).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(db.upsertItems.mock.calls[0][0])).not.toMatch(/9\.99|price/);
  });
});

describe("details", () => {
  it("falls back to getItem when getItems is restricted (403), and marks vanished listings ended", async () => {
    const restricted = Object.assign(new Error("eBay /buy/browse/v1/item/ failed (HTTP 403). 1100 Access denied"), { status: 403 });
    const gone = Object.assign(new Error("not found"), { status: 404 });
    let calls = 0;
    const ebay = {
      get calls() { return calls; },
      getItems: vi.fn(async () => { calls++; throw restricted; }),
      getItem: vi.fn(async (id) => {
        calls++;
        if (id === "v1|3|0") throw gone;
        return { itemId: id, title: "Stitch LE 500 DLP pin", image: { imageUrl: img(`G${id}`) }, localizedAspects: [{ name: "Character", value: "Stitch" }], description: "<p>x</p>", itemCreationDate: "2026-11-01T00:00:00Z" };
      }),
    };
    const updates = [];
    const db = {
      itemsNeedingDetails: vi.fn(async () => [1, 2, 3].map((n) => ({ id: `I${n}`, external_id: `v1|${n}|0`, title: "t" }))),
      updateItem: vi.fn(async (id, patch) => updates.push([id, patch])),
      addPhotos: vi.fn(async (rows) => rows.length),
    };
    const stats = await runDetails({ ebay, db, seller: { ...SELLER, ebay_api_storage_cleared: true }, marketplace: "EBAY_GB", apply: true });
    expect(stats).toMatchObject({ updated: 2, ended: 1, usedGetItem: true, callsUsed: 4 });
    expect(ebay.getItems).toHaveBeenCalledTimes(1);
    expect(updates.find(([id]) => id === "I1")[1]).toMatchObject({ characters: ["Stitch"], release_location: "Disneyland Paris", edition_size: 500, listed_at: "2026-11-01T00:00:00.000Z" });
    expect(updates.find(([id]) => id === "I3")[1]).toMatchObject({ listing_state: "ended" });
  });
});

describe("details priority", () => {
  it("re-matches the unmatched photos of a listing once its details arrive, and only those", async () => {
    const ebay = { calls: 0, getItems: vi.fn(async (ids) => ({ items: ids.map((id) => ({ itemId: id, title: "Stitch 2019 LE 500 pin", image: { imageUrl: img(`G${id}`) }, localizedAspects: [{ name: "Year", value: "2019" }], description: "x" })) })) };
    const db = {
      itemsNeedingDetails: vi.fn(async () => [
        { id: "U", external_id: "1", title: "t", priority: "unmatched" },
        { id: "N", external_id: "2", title: "t", priority: "no_year_or_edition" },
      ]),
      updateItem: vi.fn(async () => {}),
      addPhotos: vi.fn(async (rows) => rows.length),
      rematchUnmatched: vi.fn(async () => 2),
    };
    const stats = await runDetails({ ebay, db, seller: { ...SELLER, ebay_api_storage_cleared: true }, marketplace: "EBAY_GB", apply: true });
    expect(db.rematchUnmatched).toHaveBeenCalledTimes(1);
    expect(db.rematchUnmatched.mock.calls[0][0]).toBe("U");
    expect(stats).toMatchObject({ updated: 2, rematched: 2, byPriority: { unmatched: 1, no_year_or_edition: 1 } });
  });

  it("keeps the listings already fetched when the call budget runs out mid-group", async () => {
    let calls = 0;
    const ebay = {
      get calls() { return calls; },
      getItems: vi.fn(async () => { calls++; throw Object.assign(new Error("403"), { status: 403 }); }),
      getItem: vi.fn(async (id) => {
        if (calls >= 3) throw new CallBudgetError("Stopped: budget used up.");
        calls++;
        return { itemId: id, title: "Stitch pin", image: { imageUrl: img(`G${id}`) } };
      }),
    };
    const db = {
      itemsNeedingDetails: vi.fn(async () => [1, 2, 3, 4].map((n) => ({ id: `I${n}`, external_id: String(n), title: "t", priority: "unmatched" }))),
      updateItem: vi.fn(async () => {}),
      addPhotos: vi.fn(async (rows) => rows.length),
      rematchUnmatched: vi.fn(async () => 1),
    };
    const stats = await runDetails({ ebay, db, seller: { ...SELLER, ebay_api_storage_cleared: true }, marketplace: "EBAY_GB", apply: true });
    expect(stats).toMatchObject({ updated: 2, rematched: 2, callsUsed: 3 });
    expect(stats.stoppedEarly).toMatch(/budget/);
  });

  it("a dry run reports the priorities and re-matches nothing", async () => {
    const db = { itemsNeedingDetails: vi.fn(async () => [{ id: "U", external_id: "1", priority: "unmatched" }]), rematchUnmatched: vi.fn() };
    const stats = await runDetails({ ebay: {}, db, seller: { ...SELLER, ebay_api_storage_cleared: true }, marketplace: "EBAY_GB", apply: false });
    expect(stats.byPriority).toEqual({ unmatched: 1 });
    expect(db.rematchUnmatched).not.toHaveBeenCalled();
  });

  it("the refreshed hint uses the new details and keeps the queue's candidates and sets", () => {
    const old = buildHint({ title: "t" }, { sets: ["Halloween 2019"], candidates: [{ pinhuntId: "PHUK-1", score: 0.9 }], strong: true });
    const h = refreshedHint(old, { title: "Stitch pin", characters: ["Stitch"], release_year: 2019, edition_size: 500, series: "Villains" });
    expect(h).toMatchObject({ characters: ["Stitch"], year: 2019, editionSize: 500, candidates: ["PHUK-1"], textStrong: true, skipIfPinHasImage: true });
    expect(h.sets).toEqual(["Halloween 2019", "Villains"]);
    expect(refreshedHint(null, { title: "x" })).not.toHaveProperty("candidates");
  });
});

describe("variations", () => {
  const variation = (v, character, keys) => ({
    itemId: `v1|900|${v}`, title: "Tiana's Bayou Mystery Pins", itemWebUrl: "https://www.ebay.co.uk/itm/900",
    image: { imageUrl: img(keys[0]) }, additionalImages: keys.slice(1).map((k) => ({ imageUrl: img(k) })),
    localizedAspects: [{ name: "Character", value: character }, { name: "Brand", value: "Disney" }, { name: "Year", value: "2024" }],
  });

  it("finds listings whose variations aren't stored yet", () => {
    expect(variationGroupId("v1|900|12")).toBe("900");
    expect(variationGroupId("v1|900|0")).toBeNull();
    const rows = [{ id: "A", external_id: "v1|900|12" }, { id: "B", external_id: "v1|800|1" }, { id: "C", external_id: "v1|800|2" }, { id: "D", external_id: "v1|700|0" }];
    expect(groupsToExpand(rows)).toEqual([{ groupId: "900", parent: rows[0] }]);
  });

  it("names the pin from the item specifics that differ between variations", () => {
    const items = [variation(1, "Tiana", ["T1"]), variation(2, "Louis", ["L1"])];
    expect(varyingAspects(items)).toEqual(["Character"]);
    const row = variationToItem(items[1], { sellerId: "S", varying: ["Character"] });
    expect(row).toMatchObject({ external_id: "v1|900|2", title: "Tiana's Bayou Mystery Pins – Character: Louis", release_year: 2024, source: "ebay_active" });
    expect(row.details_fetched_at).toBeTruthy();
  });

  it("dry run: counts listings and calls only", async () => {
    const db = { variationEntries: vi.fn(async () => [{ id: "A", external_id: "v1|900|1" }, { id: "B", external_id: "v1|901|3" }]) };
    const stats = await runVariations({ ebay: {}, db, seller: SELLER, marketplace: "EBAY_GB", apply: false });
    expect(stats).toMatchObject({ listings: 2, toFetch: 2, callsNeeded: 2, expanded: 0 });
  });

  it("keeps each pin as a listing with its own photos, skips shared photos, and sets the group shots aside", async () => {
    let calls = 0;
    const ebay = {
      get calls() { return calls; },
      getItemsByItemGroup: vi.fn(async (g) => {
        calls++;
        if (g === "901") throw Object.assign(new Error("gone"), { status: 404 });
        return { items: [variation(1, "Tiana", ["T1", "SET"]), variation(2, "Louis", ["L1", "L2", "SET"])] };
      }),
    };
    const photos = [];
    const db = {
      variationEntries: vi.fn(async () => [{ id: "P", external_id: "v1|900|1" }, { id: "E", external_id: "v1|901|1" }]),
      upsertItems: vi.fn(async (rows) => new Map(rows.map((r) => [r.external_id, { itemId: r.external_id === "v1|900|1" ? "P" : "N2", created: r.external_id !== "v1|900|1" }]))),
      addPhotos: vi.fn(async (rows) => { photos.push(...rows); return rows.length; }),
      setAsideGroupPhotos: vi.fn(async () => 3),
      updateItem: vi.fn(async () => {}),
    };
    const stats = await runVariations({ ebay, db, seller: { ...SELLER, ebay_api_storage_cleared: true }, marketplace: "EBAY_GB", apply: true });
    expect(stats).toMatchObject({ expanded: 1, variations: 2, newListings: 1, photosAdded: 3, groupPhotosSetAside: 3, ended: 1, callsUsed: 2 });
    expect(photos.map((p) => [p.item_id, p.image_key])).toEqual([["P", "ebay:T1"], ["N2", "ebay:L1"], ["N2", "ebay:L2"]]);
    expect(db.setAsideGroupPhotos).toHaveBeenCalledWith("P", ["ebay:T1"]);
    expect(db.updateItem).toHaveBeenCalledWith("E", expect.objectContaining({ listing_state: "ended" }));
  });

  it("needs the eBay API-terms review before keeping anything", async () => {
    const db = { variationEntries: vi.fn(async () => []) };
    await expect(runVariations({ ebay: {}, db, seller: { ...SELLER, ebay_api_storage_cleared: false }, marketplace: "EBAY_GB", apply: true })).rejects.toThrow(/marketplace terms/);
  });
});

describe("listing lifecycle fields", () => {
  it("records when a listing started and a gallery signature that changes with its photos", () => {
    const row = summaryToItem(summary(7, { itemCreationDate: "2026-11-20T10:00:00.000Z" }), "S1");
    expect(row).toMatchObject({ listed_at: "2026-11-20T10:00:00.000Z", listing_state: "active" });
    expect(row.images_signature).toBe(imagesSignature([img("K7")]));
    expect(imagesSignature([img("A"), img("B")])).toBe(imagesSignature([img("A", 1600), img("B", 225)]));
    expect(imagesSignature([img("A"), img("B")])).not.toBe(imagesSignature([img("B"), img("A")]));
    expect(summaryToItem(summary(8, { itemCreationDate: "nonsense" }), "S1").listed_at).toBeNull();
    expect(summaryToItem(summary(9, { title: "Disneyland Paris Stitch Surfing LE 700 pin" }), "S1"))
      .toMatchObject({ release_location: "Disneyland Paris", edition_size: 700, edition_type: "Limited Edition", pin_name: "Stitch Surfing", extractor_version: 4 });
  });
});

describe("seller files", () => {
  it("groups files by the manifest's listing id and keeps unknown columns as item specifics", () => {
    const rows = parseCsv('File,Item number,Title,Character,Notes\r\n"a.jpg",111,"Stitch ""Surf"" LE 500",Stitch,\nb.jpg,111,,,second\nc.jpg,222,Hatbox Ghost,,\n');
    expect(rows[0]).toMatchObject({ file: "a.jpg", "item number": "111", title: 'Stitch "Surf" LE 500' });
    const plan = planFileImport(["a.jpg", "b.jpg", "c.jpg", "d.jpg"], rows);
    expect(plan.unknownFiles).toEqual(["d.jpg"]);
    const first = plan.items.find((i) => i.external_id === "111");
    expect(first.photos.map((p) => p.position)).toEqual([0, 1]);
    expect(first.item_specifics).toEqual({ character: ["Stitch"], notes: ["second"] });
    expect(plan.items.find((i) => i.external_id === "d").title).toBeNull();
  });

  it("rejects a non-https listing url in the manifest", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "http://www.ebay.co.uk/itm/1", "not a url"]) {
      const rows = [{ file: "a.jpg", "item number": "1", url: bad }];
      expect(() => planFileImport(["a.jpg"], rows)).toThrow(/https/);
    }
    const ok = planFileImport(["a.jpg"], [{ file: "a.jpg", "item number": "1", url: "https://www.ebay.co.uk/itm/1" }]);
    expect(ok.items[0].listing_url).toBe("https://www.ebay.co.uk/itm/1");
  });

  it("stores the seller's files, skipping exact and near duplicates", async () => {
    const red = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#c00" } }).jpeg().toBuffer();
    const half = Buffer.from(Array.from({ length: 40 * 40 * 3 }, (_, i) => (Math.floor(i / 3) % 40 < 20 ? 255 : 0)));
    const split = await sharp(half, { raw: { width: 40, height: 40, channels: 3 } }).jpeg().toBuffer();
    const files = { "a.jpg": red, "b.jpg": red, "c.jpg": split };
    const photos = [];
    const db = {
      knownHashes: vi.fn(async () => []),
      upsertItem: vi.fn(async (row) => ({ itemId: `item-${row.external_id}` })),
      addPhotosReturning: vi.fn(async (rows) => rows.map((r) => { const p = { id: `p${photos.length}`, status: "discovered", ...r }; photos.push(p); return p; })),
      updatePhoto: vi.fn(async (id, patch) => Object.assign(photos.find((p) => p.id === id), patch)),
    };
    const storage = { upload: vi.fn(async () => {}) };
    const stats = await runImportFiles({ db, storage, sharp, seller: SELLER, files: Object.keys(files), readFile: async (f) => files[f], manifestRows: [], apply: true });
    expect(stats).toMatchObject({ files: 3, items: 3, stored: 2, duplicate: 1, failed: 0 });
    expect(photos.find((p) => p.status === "duplicate").duplicate_of).toBe("p0");
    expect(storage.upload.mock.calls[0][0]).toBe("S1/p0.jpg");
  });
});

describe("queue", () => {
  const stored = (n, title = `Stitch pin ${n}`) => ({
    id: `p${n}`, sha256: `sha${n}`, storage_path: `S1/p${n}.jpg`, position: 0,
    item: { source: "ebay_active", external_id: `v1|${n}|0`, title, characters: ["Stitch"], pin_name: title },
  });

  it("creates one matcher batch of the chosen size, with hints, skipping lots and photos already in the matcher", async () => {
    const photo = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#888" } }).png().toBuffer();
    const db = {
      photosToQueue: vi.fn(async () => [stored(1), stored(2, "Job lot 10 pins"), stored(3), stored(4), stored(5)]),
      downloadPhoto: vi.fn(async () => photo),
      updatePhoto: vi.fn(async () => {}),
    };
    const added = [];
    const bulk = {
      existingHashes: vi.fn(async () => new Set(["sha3"])),
      createBatch: vi.fn(async () => "B1"),
      addItem: vi.fn(async (batchId, row, bytes) => { added.push({ row, bytes }); return `bi${added.length}`; }),
    };
    const dry = await runQueue({ db, bulk, sharp, seller: SELLER, positions: [0], limit: 3, apply: false });
    expect(dry).toMatchObject({ skippedLots: 1, alreadyInMatcher: 1, toQueue: 2, queued: 0 });
    expect(bulk.createBatch).not.toHaveBeenCalled();

    const stats = await runQueue({ db, bulk, sharp, seller: SELLER, positions: [0], limit: 3, apply: true });
    expect(stats).toMatchObject({ queued: 2, batchId: "B1" });
    expect(bulk.createBatch.mock.calls[0][0]).toMatchObject({ supplier_name: "DisneyPinLocators23", permission_basis: "written_permission", permission_public_display: true });
    expect(added[0].row).toMatchObject({ original_filename: "eBay v1|1|0 · Stitch pin 1", original_sha256: "sha1", width: 2400, height: 1600 });
    expect(added[0].row.description.hint).toMatchObject({ title: "Stitch pin 1", characters: ["Stitch"], skipIfPinHasImage: true });
    // Items from older extraction rules get fresh attributes at queue time.
    expect(added[0].row.description.hint.terms).toEqual(["Stitch 1"]);
    expect(db.updatePhoto).toHaveBeenCalledWith("p1", { status: "queued", bulk_batch_id: "B1", bulk_item_id: "bi1" });
  });

  it("refuses a seller whose permission doesn't cover modification", async () => {
    await expect(runQueue({ db: {}, bulk: {}, sharp, seller: { ...SELLER, allow_modification: false }, positions: [0], limit: 1, apply: true }))
      .rejects.toThrow(/modification/);
  });
});

describe("seller usernames", () => {
  it("rejects store names with spaces and characters that would break eBay's seller filter", () => {
    expect(ebayUsernameProblem("My-D Pins")).toMatch(/store or display name/);
    expect(ebayUsernameProblem("bad}name")).toMatch(/can't contain/);
    expect(ebayUsernameProblem("dream499")).toBeNull();
    expect(() => parseArgs(["probe", "--seller", "My-D Pins"])).toThrow(/not an eBay username/);
    // A direct supplier (not eBay) may have any display-style name.
    expect(parseArgs(["status", "--seller", "BALELE Pins", "--platform", "direct"]).seller).toBe("BALELE Pins");
  });

  it("verifies the exact username from the listings eBay returns", () => {
    expect(usernameCheck("dream499", ["dream499"], 120)).toMatchObject({ verified: true, exactUsername: "dream499" });
    expect(usernameCheck("dream499", ["Dream499"], 120)).toMatchObject({ verified: true, exactUsername: "Dream499", note: expect.stringMatching(/Register that exact spelling/) });
    expect(usernameCheck("qualitypins4u", [], 0)).toMatchObject({ verified: false, note: expect.stringMatching(/username is wrong/) });
    expect(usernameCheck("x", ["someoneelse"], 5)).toMatchObject({ verified: false });
  });

  it("probe reports the username check", async () => {
    const client = fakeBrowse({ total: 3 }).client(5);
    const search = client.searchSeller;
    client.searchSeller = async (args) => {
      const page = await search(args);
      return { ...page, itemSummaries: page.itemSummaries.map((x) => ({ ...x, seller: { username: "Dream499" } })) };
    };
    const report = await runProbe({ ebay: client, seller: "dream499" });
    expect(report.username).toMatchObject({ verified: true, exactUsername: "Dream499" });
  });
});

describe("catalogue precheck", () => {
  const REAL = "https://cdn.pinhunt.test/pin-catalogue/a.jpg";
  const pin = (id, image_url = null, extra = {}) => ({ pinhunt_id: id, image_url, release_year: null, limited_edition_size: null, ...extra });
  const item = (title, extra = {}) => ({ id: "i1", title, category: "Other Disney Pins & Patches", ...extra });

  it("searches by the listing's distinctive words only", () => {
    expect(precheckTokens({ title: "Disney Pin Trading DLP Stitch Valentine's Day LE 700 2024 New" })).toEqual(["stitch", "valentine", "day"]);
  });

  it("treats hotlinked eBay pictures as no catalogue photo", () => {
    expect(isApprovedCatalogueImage("https://i.ebayimg.com/images/g/x/s-l500.jpg")).toBe(false);
    expect(isApprovedCatalogueImage(REAL)).toBe(true);
    expect(isApprovedCatalogueImage(null)).toBe(false);
  });

  it("only sets a listing aside when every plausible pin already has a real photo", () => {
    expect(classifyCatalogueMatch(item("Stitch pin"), [pin("PHUK-1", REAL), pin("PHUK-2", REAL)]).check).toBe("has_image");
    expect(classifyCatalogueMatch(item("Stitch pin"), [pin("PHUK-1"), pin("PHUK-2", "https://i.ebayimg.com/images/g/k/s-l1.jpg")]).check).toBe("missing_image");
    expect(classifyCatalogueMatch(item("Stitch pin"), [pin("PHUK-1", REAL), pin("PHUK-2")]).check).toBe("ambiguous");
    expect(classifyCatalogueMatch(item("Stitch pin"), []).check).toBe("possible_new_pin");
    expect(classifyCatalogueMatch(item("Stitch pin"), Array.from({ length: 9 }, (_, i) => pin(`PHUK-${i}`, REAL))).check).toBe("ambiguous");
    expect(classifyCatalogueMatch(item("Stitch Christmas ornament", { category: "Ornaments" }), []).check).toBe("not_a_pin");
  });

  it("an LE size or year that differs rules a catalogue pin out", () => {
    const pins = [pin("PHUK-1", REAL, { limited_edition_size: 500 }), pin("PHUK-2", null, { limited_edition_size: 700 })];
    expect(classifyCatalogueMatch(item("Stitch pin", { edition_size: 700 }), pins)).toMatchObject({ check: "missing_image", candidates: [{ pinhuntId: "PHUK-2" }] });
    expect(classifyCatalogueMatch(item("Stitch pin", { edition_size: 500 }), pins).check).toBe("has_image");
  });

  it("records results with --apply, retries with fewer words, and writes nothing on a dry run", async () => {
    const rows = [item("Stitch Valentine Day Heart pin"), { ...item("Mickey pin"), id: "i2" }];
    let served = false;
    const db = {
      itemsToPrecheck: vi.fn(async () => (served ? [] : ((served = true), rows))),
      searchCatalogue: vi.fn(async (tokens) => (tokens[0] === "mickey" ? [pin("PHUK-9", REAL)] : tokens.length === 2 ? [pin("PHUK-5")] : [])),
      updateItem: vi.fn(async () => {}),
    };
    const stats = await runPrecheck({ db, seller: SELLER, limit: 50, apply: true });
    expect(stats).toMatchObject({ checked: 2, missing_image: 1, has_image: 1, skippedLater: 1 });
    expect(db.searchCatalogue.mock.calls.map((c) => c[0])).toEqual([["stitch", "valentine", "day", "heart"], ["stitch", "valentine"], ["mickey"]]);
    expect(db.updateItem).toHaveBeenCalledWith("i2", expect.objectContaining({ catalogue_check: "has_image", catalogue_candidates: [{ pinhuntId: "PHUK-9", hasImage: true }] }));

    served = false;
    db.updateItem.mockClear();
    await runPrecheck({ db, seller: SELLER, limit: 50, apply: false });
    expect(db.updateItem).not.toHaveBeenCalled();
  });

  it("writes only the timestamp when the result hasn't changed, and backs off failed listings", async () => {
    const same = { ...item("Mickey pin"), id: "i1", catalogue_check: "has_image", catalogue_candidates: [{ pinhuntId: "PHUK-9", hasImage: true }] };
    const changed = { ...item("Mickey pin"), id: "i2", catalogue_check: "unchecked", catalogue_candidates: [] };
    let served = false;
    const db = {
      itemsToPrecheck: vi.fn(async () => (served ? [] : ((served = true), [same, changed]))),
      searchCatalogue: vi.fn(async () => [pin("PHUK-9", REAL)]),
      updateItem: vi.fn(async () => {}),
    };
    const stats = await runPrecheck({ db, seller: SELLER, limit: 50, apply: true, retryAfterDays: 7 });
    expect(stats).toMatchObject({ checked: 2, has_image: 2, unchanged: 1 });
    expect(db.updateItem).toHaveBeenCalledWith("i1", { catalogue_checked_at: expect.any(String) });
    expect(db.updateItem).toHaveBeenCalledWith("i2", expect.objectContaining({ catalogue_check: "has_image" }));
    // Failed listings are offered again only if last tried 7+ days ago.
    const triedBefore = db.itemsToPrecheck.mock.calls[0][3];
    expect(Date.now() - Date.parse(triedBefore)).toBeGreaterThanOrEqual(7 * 86_400_000 - 5_000);
    expect(db.itemsToPrecheck.mock.calls[0][2]).toBeNull();
  });

  it("--retry-after-days is parsed and bounded", () => {
    expect(parseArgs(["precheck", "--seller", "qualitypins4u", "--limit", "10", "--retry-after-days", "7"]).retryAfterDays).toBe(7);
    expect(() => parseArgs(["precheck", "--seller", "qualitypins4u", "--limit", "10", "--retry-after-days", "0"])).toThrow();
  });

  it("store-photos and queue leave out listings whose pin already has a photo", async () => {
    const photo = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#888" } }).png().toBuffer();
    const stored = (n, check) => ({ id: `p${n}`, sha256: `sha${n}`, storage_path: `S1/p${n}.jpg`, position: 0, item: { source: "ebay_active", external_id: `${n}`, title: `Stitch pin ${n}`, catalogue_check: check } });
    const db = { photosToQueue: vi.fn(async () => [stored(1, "has_image"), stored(2, "missing_image"), stored(3, "unchecked")]), downloadPhoto: async () => photo, updatePhoto: async () => {} };
    const bulk = { existingHashes: async () => new Set(), createBatch: async () => "B1", addItem: async () => "bi" };
    expect(await runQueue({ db, bulk, sharp, seller: SELLER, positions: [0], limit: 10, apply: false }))
      .toMatchObject({ skippedPinHasImage: 1, notPrechecked: 1, toQueue: 2 });
    expect(db.photosToQueue.mock.calls[0][4]).toEqual({ includeImaged: false, includeNonPins: false, only: null });
    expect(await runQueue({ db, bulk, sharp, seller: SELLER, positions: [0], limit: 10, includeImaged: true, apply: false }))
      .toMatchObject({ skippedPinHasImage: 0, toQueue: 3 });

    const storeDb = { photosToStore: vi.fn(async () => [{ id: "a", source_url: "u", item: { title: "Stitch pin", catalogue_check: "has_image" } }, { id: "b", source_url: "u", item: { title: "Stitch pin", catalogue_check: "missing_image" } }]) };
    const st = await runStorePhotos({ db: storeDb, seller: { ...SELLER, ebay_api_storage_cleared: true }, positions: [0], limit: 10, apply: false });
    expect(st).toMatchObject({ selected: 1, skippedPinHasImage: 1 });
  });

  it("queue --since and --source reach the database selection (drop folder: this pass's uploads only)", async () => {
    const db = { photosToQueue: vi.fn(async () => []) };
    await runQueue({ db, bulk: { existingHashes: async () => new Set() }, sharp, seller: SELLER, positions: [0], limit: 10, since: "2026-12-06T10:00:00.000Z", source: "seller_upload", apply: false });
    expect(db.photosToQueue.mock.calls[0][4]).toMatchObject({ since: "2026-12-06T10:00:00.000Z", source: "seller_upload" });
    expect(parseArgs(["queue", "--seller", "ace", "--limit", "5", "--since", "2026-12-06T10:00:00Z", "--source", "seller_upload"])).toMatchObject({ since: "2026-12-06T10:00:00.000Z", source: "seller_upload" });
    expect(() => parseArgs(["queue", "--seller", "ace", "--limit", "5", "--since", "yesterday"])).toThrow(/--since/);
  });

  it("--only reaches the database selection for details, store-photos and queue", async () => {
    const only = ["missing_image"];
    const db = { photosToQueue: vi.fn(async () => []), photosToStore: vi.fn(async () => []), itemsNeedingDetails: vi.fn(async () => []) };
    await runQueue({ db, bulk: { existingHashes: async () => new Set() }, sharp, seller: SELLER, positions: [0], limit: 10, only, apply: false });
    await runStorePhotos({ db, seller: { ...SELLER, ebay_api_storage_cleared: true }, positions: [0], limit: 10, only, apply: false });
    await runDetails({ db, ebay: {}, seller: { ...SELLER, ebay_api_storage_cleared: true }, limit: 10, only, apply: false });
    expect(db.photosToQueue.mock.calls[0][4].only).toEqual(only);
    expect(db.photosToStore.mock.calls[0][3].only).toEqual(only);
    expect(db.itemsNeedingDetails.mock.calls[0][2].only).toEqual(only);
  });
});

describe("ignored seller filter", () => {
  const withSellers = (client, names) => {
    const search = client.searchSeller;
    client.searchSeller = async (args) => {
      const page = await search(args);
      return { ...page, itemSummaries: page.itemSummaries.map((x, i) => ({ ...x, seller: { username: names[i % names.length] } })) };
    };
    return client;
  };

  it("a page with other sellers' listings is refused", () => {
    expect(() => assertSellerPage({ itemSummaries: [{ seller: { username: "Dream499" } }] }, "dream499")).not.toThrow();
    expect(() => assertSellerPage({ itemSummaries: [{ seller: { username: "vidaxluk" } }] }, "dream499")).toThrow(SellerFilterError);
  });

  it("discover keeps nothing and stops after one call when eBay ignores the filter", async () => {
    const client = withSellers(fakeBrowse({ total: 900 }).client(10), ["vidaxluk", "gemfoil"]);
    const db = { upsertItems: vi.fn(), addPhotos: vi.fn() };
    await expect(runDiscover({ ebay: client, db, seller: { ...SELLER, platform_username: "dream499", ebay_api_storage_cleared: true }, marketplace: "EBAY_GB", categories: ["1"], apply: true }))
      .rejects.toThrow(/ignored the seller filter/);
    expect(client.calls).toBe(1);
    expect(db.upsertItems).not.toHaveBeenCalled();
  });

  it("probe flags it, and says the totals aren't the seller's", async () => {
    const report = await runProbe({ ebay: withSellers(fakeBrowse({ total: 50 }).client(5), ["vidaxluk"]), seller: "dream499" });
    expect(report.sellerFilterIgnored).toBe(true);
    expect(report.username).toMatchObject({ verified: false, note: expect.stringMatching(/whole category/) });
  });
});

describe("details after precheck", () => {
  it("passes the precheck skips to the query and reports unchecked listings", async () => {
    const db = { itemsNeedingDetails: vi.fn(async () => [{ id: "I1", external_id: "1", catalogue_check: "missing_image" }, { id: "I2", external_id: "2", catalogue_check: "unchecked" }]) };
    const stats = await runDetails({ ebay: {}, db, seller: { ...SELLER, ebay_api_storage_cleared: true }, marketplace: "EBAY_GB", apply: false });
    expect(db.itemsNeedingDetails.mock.calls[0][2]).toEqual({ includeImaged: false, includeNonPins: false, only: null });
    expect(stats).toMatchObject({ pending: 2, notPrechecked: 1 });
  });
});

describe("listing-first catalogue match", () => {
  const pin = (id, title, extra = {}) => ({ pinhunt_id: id, title, collection: "", brand: "Disney", origin: null, main_character: null, all_characters: null, release_year: null, limited_edition_size: null, image_url: null, ...extra });
  const item = (title) => ({ title, ...extractAttributes({ title }) });
  // A tiny catalogue behind the same queries the CLI runs.
  const fakeQuery = (pins) => async ({ editionSize, years, words }) => pins.filter((p) =>
    (!editionSize || p.limited_edition_size === editionSize)
    && (!years || (p.release_year != null && p.release_year >= years[0] && p.release_year <= years[1]))
    && (!words || words.every((w) => `${p.title} ${p.collection} ${p.brand}`.toLowerCase().includes(w))));

  it("shortlists the series for a listing worded by release source and film (staging: Stitch Invasion)", async () => {
    const listing = item("Disney Auctions 2004 Stitch Invasion Evil Queen Snow White 1000 pin");
    expect(listing).toMatchObject({ edition_size: 1000, release_year: 2004 });
    const key = listingKey(listing);
    expect(key.tokens.find((t) => t.word === "auctions")?.alternatives).toContain("disney auctions");
    const catalogue = [
      pin("PHUK-00000030", "Snow White and the Seven Dwarfs", { collection: "Stitch Invasion", release_year: 2006, limited_edition_size: 100 }),
      pin("PHUK-00000031", "Evil Queen and Snow White Spinner", { collection: "Snow White and the Seven Dwarfs 75th Anniversary", release_year: 2012 }),
    ];
    const asked = [];
    const query = fakeQuery(catalogue);
    const r = await prematchItem(listing, async (q) => { asked.push(q); return query(q); });
    expect(asked.flatMap((q) => q.words ?? [])).not.toContain("auctions"); // a release source is never a search word
    expect(r.candidates.map((c) => c.pinhuntId)).toContain("PHUK-00000030");
    expect(r.strong).toBe(false); // year and LE differ: shortlisted, not confident
  });

  it("reads a bare edition size before \"pin\", but not a year", () => {
    expect(editionSizeFrom("Disney Auctions 2004 Stitch Invasion Evil Queen Snow White 1000 pin")).toBe(1000);
    expect(editionSizeFrom("Disney 2005 pin")).toBeNull();
    expect(editionSizeFrom("Mickey LE 300 pin")).toBe(300);
  });

  it("reads the identifying parts of a title, with codes' spelled-out forms", () => {
    const key = listingKey(item("Disney WDI D23 2019 Sidekicks Series Snow White and Dopey LE 300 pin"));
    expect(key).toMatchObject({ year: 2019, editionSize: 300 });
    expect(key.tokens.map((t) => t.word)).toEqual(["wdi", "d23", "sidekicks", "snow", "white", "dopey"]);
    expect(key.tokens[0].alternatives).toContain("imagineering");
  });

  it("picks the right sibling from title, year and LE size (pilot failure: Snow White & Dopey)", async () => {
    const catalogue = [
      pin("PHUK-00000001", "WDI D23 Expo 2019 Sidekicks - Snow White & Dopey", { release_year: 2019, limited_edition_size: 300, brand: "Walt Disney Imagineering" }),
      pin("PHUK-00000002", "WDI D23 Expo 2019 Sidekicks - Snow White & Grumpy", { release_year: 2019, limited_edition_size: 300, brand: "Walt Disney Imagineering" }),
      pin("PHUK-00000003", "Dopey and Sneezy Dancing with Snow White Pin and Print", { release_year: 2022, limited_edition_size: 3000, image_url: "https://img.test/a.jpg" }),
    ];
    const r = await prematchItem(item("Disney WDI D23 2019 Sidekicks Series Snow White and Dopey LE 300 pin"), fakeQuery(catalogue));
    expect(r.candidates[0].pinhuntId).toBe("PHUK-00000001");
    expect(r.candidates.map((c) => c.pinhuntId)).not.toContain("PHUK-00000003"); // wrong year and LE: never fetched
    expect(r).toMatchObject({ strong: true, check: "missing_image" });
  });

  it("separates series siblings by LE size (pilot failure: Mulan Portraits)", async () => {
    const catalogue = [
      pin("PHUK-00000010", "DEC Mulan Portraits - Mushu and the Ancestors", { release_year: 2020, limited_edition_size: 250, brand: "Disney Employee Center" }),
      pin("PHUK-00000011", "DEC Mulan Portraits - Mulan and Family", { release_year: 2020, limited_edition_size: 300, brand: "Disney Employee Center" }),
    ];
    const listing = item("Disney DEC 2020 Mulan Portraits Mushu and Ancestors LE 250 pin");
    const r = await prematchItem(listing, fakeQuery(catalogue));
    expect(r.candidates[0].pinhuntId).toBe("PHUK-00000010");
    expect(scoreCandidate(listingKey(listing), catalogue[1])).toBeLessThan(r.candidates[0].score - 0.5);
  });

  it("flags a possible new pin, and a strong match that already has a photo", async () => {
    expect((await prematchItem(item("Disney 2026 DSSH Duos Little Mermaid LE 400"), fakeQuery([]))).check).toBe("possible_new_pin");
    const r = await prematchItem(item("Disney Auctions 2005 Stitch Playing with Goofy Doll LE 1000 pin"), fakeQuery([
      pin("PHUK-00000020", "Disney Auctions - Stitch Playing with Goofy Doll", { release_year: 2005, limited_edition_size: 1000, image_url: "https://img.test/s.jpg" }),
    ]));
    expect(r.check).toBe("has_image");
  });

  it("queue skips strong matches that already have a photo before any AI, and passes candidates to the matcher", async () => {
    const photo = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#888" } }).jpeg().toBuffer();
    const rows = [
      { id: "p1", sha256: "s1", storage_path: "S1/p1.jpg", position: 0, item: { id: "I1", source: "ebay_active", external_id: "v1|1|0", title: "Disney WDI D23 2019 Sidekicks Series Snow White and Dopey LE 300 pin", extractor_version: 0 } },
      { id: "p2", sha256: "s2", storage_path: "S1/p2.jpg", position: 0, item: { id: "I2", source: "ebay_active", external_id: "v1|2|0", title: "Disney Auctions 2005 Stitch Playing with Goofy Doll LE 1000 pin", extractor_version: 0 } },
    ];
    const catalogue = [
      pin("PHUK-00000001", "WDI D23 Expo 2019 Sidekicks - Snow White & Dopey", { release_year: 2019, limited_edition_size: 300 }),
      pin("PHUK-00000020", "Disney Auctions - Stitch Playing with Goofy Doll", { release_year: 2005, limited_edition_size: 1000, image_url: "https://img.test/s.jpg" }),
    ];
    const updates = [];
    const db = { photosToQueue: async () => rows, downloadPhoto: async () => photo, updatePhoto: async () => {}, updateItem: async (id, p) => updates.push([id, p]), queryPins: fakeQuery(catalogue) };
    const added = [];
    const bulk = { existingHashes: async () => new Set(), createBatch: async () => "B", addItem: async (_b, row) => { added.push(row); return "bi"; } };
    const stats = await runQueue({ db, bulk, sharp, seller: SELLER, positions: [0], limit: 5, apply: true });
    expect(stats).toMatchObject({ queued: 1, textStrong: 1, skippedPinHasImage: 1 });
    expect(added[0].description.hint).toMatchObject({ candidates: ["PHUK-00000001"], textStrong: true });
    expect(updates.find(([id]) => id === "I2")[1]).toMatchObject({ catalogue_check: "has_image" });
  });
});

describe("new-pin drafts for admin review (#813)", () => {
  const ADMIN = "11111111-2222-3333-4444-555555555555";
  const item = (over = {}) => ({
    id: "I1", external_id: "v1|123|0", title: "Disney DSSH 2024 Duos Little Mermaid Ariel and Flounder LE 400 pin",
    catalogue_check: "possible_new_pin", pin_name: "Duos Little Mermaid Ariel and Flounder", characters: ["Ariel", "Flounder"],
    set_name: "Duos", series: null, release_year: 2024, edition_type: "Limited Edition", edition_size: 400,
    manufacturer: null, release_location: "Disney Studio Store Hollywood", category: "Pins",
    photos: [{ id: "P2", storage_path: "S1/p2.jpg", position: 1, status: "stored" }, { id: "P1", storage_path: "S1/p1.jpg", position: 0, status: "stored" }],
    ...over,
  });

  it("drafts a listing with a name, a set or character, and an LE size or year", () => {
    const d = draftFromItem(item(), SELLER);
    expect(d.ok).toBe(true);
    expect(d.row).toMatchObject({
      proposed_name: "Duos Little Mermaid Ariel and Flounder", brand: "Disney", series_name: "Duos",
      release_year: 2024, edition_type: "limited_edition", edition_size: 400, character_names: ["Ariel", "Flounder"],
      status: "submitted", source: "authorised_seller", seller_item_id: "I1",
    });
    expect(d.row.notes).toContain("listing v1|123|0");
  });

  it("refuses listings without enough detail, lots, non-pins and matched listings", () => {
    expect(draftFromItem(item({ set_name: null, characters: [] }), SELLER)).toMatchObject({ ok: false, reason: "no_set_or_character" });
    expect(draftFromItem(item({ release_year: null, edition_size: null }), SELLER)).toMatchObject({ ok: false, reason: "no_edition_or_year" });
    expect(draftFromItem(item({ catalogue_check: "missing_image" }), SELLER)).toMatchObject({ ok: false, reason: "not_possible_new_pin" });
    expect(draftFromItem(item({ title: "Lot of 10 Disney trading pins bundle" }), SELLER).ok).toBe(false);
  });

  it("credits the seller only when they allow public display", () => {
    expect(sellerCredit({ ...SELLER, allow_public_display: true, attribution_text: null })).toBe("DisneyPinLocators23");
    expect(sellerCredit({ ...SELLER, allow_public_display: true, attribution_text: " DPL23 " })).toBe("DPL23");
    expect(sellerCredit({ ...SELLER, allow_public_display: false })).toBeNull();
  });

  it("writes a submission with the main photo, only with --apply", async () => {
    const seller = { ...SELLER, allow_public_display: true, allow_modification: true };
    const inserted = [];
    const uploaded = [];
    const photo = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#777" } }).png().toBuffer();
    const db = {
      isAdminProfile: async (id) => id === ADMIN,
      itemsForDrafts: async () => [item(), item({ id: "I2", set_name: null, characters: [] })],
      downloadPhoto: async (p) => { expect(p).toBe("S1/p1.jpg"); return photo; },
      uploadSubmissionPhoto: async (path, buf) => uploaded.push([path, buf.subarray(0, 2).toString("hex")]),
      insertSubmission: async (row) => inserted.push(row),
    };
    const dry = await runDrafts({ db, sharp, seller, submittedBy: ADMIN, limit: 10, apply: false });
    expect(dry).toMatchObject({ considered: 2, drafted: 1, skipped: { no_set_or_character: 1 } });
    expect(inserted).toHaveLength(0);

    await runDrafts({ db, sharp, seller, submittedBy: ADMIN, limit: 10, apply: true });
    expect(uploaded).toEqual([[`${ADMIN}/seller-I1.jpg`, "ffd8"]]); // re-encoded as JPEG
    expect(inserted[0]).toMatchObject({ submitted_by: ADMIN, front_image_path: `${ADMIN}/seller-I1.jpg`, seller_photo_id: "P1", credit_text: "DisneyPinLocators23" });
  });

  it("submits only in an admin's name, refusing before anything is read or written, dry run included", async () => {
    const seller = { ...SELLER, allow_public_display: true, allow_modification: true };
    const NOT_ADMIN = "99999999-8888-7777-6666-555555555555";
    const touched = [];
    const db = {
      isAdminProfile: async (id) => id === ADMIN,
      itemsForDrafts: async () => { touched.push("items"); return [item()]; },
      insertSubmission: async () => touched.push("insert"),
    };
    for (const apply of [false, true]) {
      await expect(runDrafts({ db, sharp, seller, submittedBy: NOT_ADMIN, limit: 5, apply })).rejects.toThrow(/isn't an admin profile/);
    }
    expect(touched).toEqual([]);
  });

  it("needs --submitted-by and a seller whose permission allows public display and modification", async () => {
    const db = { isAdminProfile: async (id) => id === ADMIN, itemsForDrafts: async () => [] };
    await expect(runDrafts({ db, sharp, seller: { ...SELLER, allow_public_display: true, allow_modification: true }, limit: 5 })).rejects.toThrow(/--submitted-by/);
    await expect(runDrafts({ db, sharp, seller: { ...SELLER, allow_public_display: false, allow_modification: true }, submittedBy: ADMIN, limit: 5 })).rejects.toThrow(/public display/);
  });
});

