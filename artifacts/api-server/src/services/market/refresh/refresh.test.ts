/**
 * Market refresh (SG-06, #409): dry-run estimate, cache, TTL, dedupe, budget
 * stop, the 50-pin cap, near-miss storage, retention purge and the single
 * probe. The database is an in-memory fake and Soldgraph a fake client:
 * nothing here reaches a network.
 */
import { describe, expect, it, vi } from "vitest";
import type { CataloguePin } from "@workspace/pin-repository";
import { BudgetExceededError } from "../../soldgraph/errors";
import type { SoldgraphClient, SoldgraphSearchResult } from "../../soldgraph/client";
import { fixturePin } from "../__fixtures__/load";
import {
  MAX_PINS,
  applyBlockers,
  ingestDisabledSources,
  RefreshUsageError,
  describeFields,
  isFresh,
  parseCliArgs,
  resolveCrossPinDuplicates,
  runProbe,
  dateTextShape,
  runPurge,
  runRefresh,
  runUsageReport,
  type RefreshOptions,
} from "./refresh";
import { executeRefreshCli, formatProbe, formatPurge, formatRefresh } from "./cli";
import type {
  BudgetStatus,
  ExpiredCount,
  ListingKey,
  MarketListingRow,
  PinRef,
  RefreshStore,
  SourceRow,
  StoredAcceptedListing,
  UsageReportRow,
} from "./types";

const NOW = Date.UTC(2026, 9, 18, 12, 0, 0);
const DAY = 86_400_000;
const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();
const ON = {
  SOLDGRAPH_ENABLED: "true",
  SOLDGRAPH_API_KEY: "test-key-not-real",
  MARKET_VALUATION_V2_ENABLED: "true",
} as NodeJS.ProcessEnv;

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";
const UUID_C = "33333333-3333-4333-8333-333333333333";

const SOURCES: SourceRow[] = [
  { id: "soldgraph:ebay_gb_sold", provider: "soldgraph", market: "UK", evidenceType: "sold", enabled: true, retentionDays: 30 },
  { id: "soldgraph:ebay_fr_sold", provider: "soldgraph", market: "FR", evidenceType: "sold", enabled: false, retentionDays: 30 },
  { id: "soldgraph:vinted_gb_active", provider: "soldgraph", market: "UK", evidenceType: "active", enabled: true, retentionDays: 14 },
];

function pinRef(uuid: string, pinhuntId: string, pin: CataloguePin = fixturePin("hatbox")): PinRef {
  return { uuid, pinhuntId, pin: { ...pin, id: pinhuntId } };
}

type StoredRow = MarketListingRow & { first_seen_at: string };

class FakeStore implements RefreshStore {
  listings: StoredRow[] = [];
  revalued: string[] = [];
  deleted: ListingKey[] = [];
  upserts = 0;
  purged: string[] = [];
  budgetStatus: Omit<BudgetStatus, "month"> = { usedCredits: 0, requests: 0, limitCredits: 100, hardStop: true, origin: "default" };
  usage: UsageReportRow[] = [];

  constructor(public pins: PinRef[], public sources: SourceRow[] = SOURCES) {}

  async loadSources() { return this.sources; }
  async loadPins(ids: string[]) { return this.pins.filter(p => ids.includes(p.pinhuntId)); }
  lastSeenFilters: Array<ReadonlyMap<string, string | null> | undefined> = [];
  async lastSeen(pinUuids: string[], sourceIds: string[], now: number, filters?: ReadonlyMap<string, string | null>) {
    this.lastSeenFilters.push(filters);
    const out = new Map<string, string>();
    for (const r of this.listings) {
      if (!pinUuids.includes(r.pin_id) || !sourceIds.includes(r.source_id) || (r.expires_at !== null && Date.parse(r.expires_at) <= now)) continue;
      if (filters?.has(r.source_id) && (r.location_filter ?? null) !== filters.get(r.source_id)) continue;
      const k = `${r.pin_id}|${r.source_id}`;
      if (!out.has(k) || Date.parse(r.last_seen_at) > Date.parse(out.get(k)!)) out.set(k, r.last_seen_at);
    }
    return out;
  }
  async acceptedFor(pairs: Array<{ sourceId: string; externalId: string }>): Promise<StoredAcceptedListing[]> {
    return this.listings
      .filter(r => r.accepted && pairs.some(p => p.sourceId === r.source_id && p.externalId === r.external_id))
      .map(r => ({ pinUuid: r.pin_id, sourceId: r.source_id, externalId: r.external_id, matchScore: r.match_score }));
  }
  async upsertListings(rows: MarketListingRow[]) {
    this.upserts += 1;
    for (const row of rows) {
      const i = this.listings.findIndex(r =>
        r.source_id === row.source_id && r.external_id === row.external_id && r.pin_id === row.pin_id);
      if (i >= 0) this.listings[i] = { ...this.listings[i], ...row };
      else this.listings.push({ ...row, first_seen_at: row.last_seen_at });
    }
  }
  async deleteListings(keys: ListingKey[]) {
    this.deleted.push(...keys);
    this.listings = this.listings.filter(r =>
      !keys.some(k => k.pinUuid === r.pin_id && k.sourceId === r.source_id && k.externalId === r.external_id));
  }
  async budget(month: string): Promise<BudgetStatus> { return { month, ...this.budgetStatus }; }
  /** The purge_market_listings() age rule (055): never a row of a no-limit source. */
  private expiredRow(r: StoredRow, now: number): boolean {
    const s = this.sources.find(x => x.id === r.source_id)!;
    if (s.retentionDays === null) return false;
    return (r.expires_at !== null && Date.parse(r.expires_at) <= now) || Date.parse(r.last_seen_at) + s.retentionDays * DAY <= now;
  }
  async countExpired(sourceId: string | null, now: number): Promise<ExpiredCount[]> {
    return this.sources.filter(s => (sourceId === null || s.id === sourceId) && s.retentionDays !== null).map(s => ({
      sourceId: s.id,
      count: this.listings.filter(r => r.source_id === s.id && this.expiredRow(r, now)).length,
    }));
  }
  async purgeExpired(sourceId: string) {
    this.purged.push(sourceId);
    const before = this.listings.length;
    const expired = await this.countExpired(sourceId, NOW);
    this.listings = this.listings.filter(r => !(r.source_id === sourceId && this.expiredRow(r, NOW)));
    expect(before - this.listings.length).toBe(expired.reduce((n, e) => n + e.count, 0));
    return before - this.listings.length;
  }
  async usageRows(from: string) { return this.usage.filter(u => u.month >= from); }
  async budgets() { return []; }
  async revalue(uuid: string) {
    this.revalued.push(uuid);
    return { status: "saved" as const, valuations: [] };
  }
}

/** A stored row as the refresh would have written it. */
function storedRow(over: Partial<StoredRow>): StoredRow {
  return {
    source_id: "soldgraph:ebay_gb_sold", external_id: "old-1", pin_id: UUID_A, title: "Hatbox Ghost pin",
    price: 20, shipping: null, currency: "GBP", sold_date: iso(10), price_kind: "sold", best_offer_accepted: false,
    listing_url: null, match_score: 80, accepted: true, rejection_reason: null, parsed: {},
    first_seen_at: iso(1), last_seen_at: iso(1), expires_at: new Date(NOW + 29 * DAY).toISOString(),
    site: "uk", location_filter: "domestic", item_country: null, displayed_currency: "GBP", price_is_converted: null, buying_options: null,
    ...over,
  };
}

const SOLD_ROWS = [
  {
    item_id: "uk-1", title: "Disney Hatbox Ghost pin LE 2000 Haunted Mansion 50th", price: { value: "24.99", currency: "GBP" },
    sold_date: "2026-10-10T10:00:00Z", best_offer_accepted: false, url: "https://www.ebay.co.uk/itm/1?x=1",
    image_url: "https://i.ebayimg.example/IMAGE_SENTINEL.jpg", seller: { username: "SELLER_SENTINEL" },
  },
  {
    item_id: "uk-2", title: "Disney Hatbox Ghost pin LE 500 Haunted Mansion 50th", price: 40, currency: "GBP",
    sold_date: "2026-10-09T10:00:00Z", best_offer_accepted: false,
  },
  { item_id: "uk-3", title: "Mickey Mouse fridge magnet", price: 3, currency: "GBP", sold_date: "2026-10-09T10:00:00Z" },
];

function fakeClient(rows: unknown[] = SOLD_ROWS, opts: { failOn?: number; error?: Error } = {}) {
  let n = 0;
  const search = vi.fn(async (_route: string, _params?: unknown, _opts?: unknown): Promise<SoldgraphSearchResult<unknown>> => {
    n += 1;
    if (opts.failOn !== undefined && n >= opts.failOn) throw opts.error ?? new BudgetExceededError("2026-10", 100, 100);
    return { rows, pages: 1, truncated: false, requestIds: [] };
  });
  return { client: { search } as unknown as SoldgraphClient, search };
}

function opts(over: Partial<RefreshOptions> = {}): RefreshOptions {
  return {
    command: "refresh", pinhuntIds: ["PHUK-A"], sources: ["soldgraph:ebay_gb_sold"], queriesPerSource: 1,
    soldTtlDays: 7, activeTtlDays: 2, apply: false, confirmCredits: null, ...over,
  };
}

function deps(store: FakeStore, client?: SoldgraphClient, env: NodeJS.ProcessEnv = ON) {
  const createClient = vi.fn(() => {
    if (!client) throw new Error("no client in this test");
    return client;
  });
  return { d: { store, env, now: () => NOW, createClient }, createClient };
}

// ─── Arguments ───────────────────────────────────────────────────────────────

describe("parseCliArgs", () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `PHUK-${String(i).padStart(8, "0")}`);

  it("defaults to a dry run of the refresh command", () => {
    const o = parseCliArgs(["--pinhunt-ids", "PHUK-1,PHUK-2,PHUK-1", "--sources", "soldgraph:ebay_gb_sold"]);
    expect(o).toMatchObject({ command: "refresh", pinhuntIds: ["PHUK-1", "PHUK-2"], apply: false, confirmCredits: null, queriesPerSource: 1, soldTtlDays: 7, activeTtlDays: 2 });
  });

  it(`refuses a list of more than ${MAX_PINS} pins, from flags or a file`, () => {
    expect(() => parseCliArgs(["--pinhunt-ids", ids(51).join(","), "--sources", "soldgraph:ebay_gb_sold"])).toThrow(RefreshUsageError);
    expect(() => parseCliArgs(["--ids-file", "f.txt", "--sources", "soldgraph:ebay_gb_sold"], () => ids(51).join("\n"))).toThrow(/most per run is 50/);
    expect(parseCliArgs(["--ids-file", "f.txt", "--sources", "soldgraph:ebay_gb_sold"], () => `# pilot\n${ids(50).join("\n")}\n`).command).toBe("refresh");
  });

  it("has no --all, and needs an explicit pin and source list", () => {
    expect(() => parseCliArgs(["--all", "--sources", "soldgraph:ebay_gb_sold"])).toThrow(/no --all/);
    expect(() => parseCliArgs(["--sources", "soldgraph:ebay_gb_sold"])).toThrow(/--pinhunt-ids/);
    expect(() => parseCliArgs(["--pinhunt-ids", "PHUK-1"])).toThrow(/--sources/);
    expect(() => parseCliArgs(["--pinhunt-ids", "PHUK-1", "--sources", "ebay_browse:ebay_fr_active"])).toThrow(/Unknown source/);
  });

  describe("eBay live sources (#856)", () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `PHUK-${String(i + 1).padStart(8, "0")}`).join("\n");
    const many = (n: number) => () => ids(n);

    it("accepts the eBay live sources and up to 500 pins when only they are given", () => {
      const o = parseCliArgs(["--ids-file", "f", "--sources", "ebay_browse:ebay_gb_active,ebay_browse:ebay_us_active"], many(500));
      expect(o).toMatchObject({ command: "refresh", sources: ["ebay_browse:ebay_gb_active", "ebay_browse:ebay_us_active"] });
      expect(o.command === "refresh" && o.pinhuntIds.length).toBe(500);
      expect(() => parseCliArgs(["--ids-file", "f", "--sources", "ebay_browse:ebay_gb_active"], many(501))).toThrow(/most per run is 500/);
    });

    it("keeps the 50-pin limit when a paid source is in the list", () => {
      expect(() => parseCliArgs(["--ids-file", "f", "--sources", "ebay_browse:ebay_gb_active,soldgraph:ebay_gb_sold"], many(51)))
        .toThrow(/most per run is 50 /);
    });

    it("never probes an eBay source", () => {
      expect(() => parseCliArgs(["probe", "--pinhunt-id", "PHUK-1", "--source", "ebay_browse:ebay_gb_active"])).toThrow(/Soldgraph sources only/);
    });

    it("takes --production only as a 20-character ref", () => {
      const ref = "abcdefghijklmnopqrst";
      expect(parseCliArgs(["--pinhunt-ids", "PHUK-1", "--sources", "ebay_browse:ebay_gb_active", "--production", ref]))
        .toMatchObject({ production: ref });
      expect(() => parseCliArgs(["--pinhunt-ids", "PHUK-1", "--sources", "ebay_browse:ebay_gb_active", "--production", "prod"]))
        .toThrow(/20-character/);
    });

    it("needs the eBay keys before --apply", () => {
      const plan = { missingSources: [], disabledSources: [], worstCaseCredits: 0, overBudget: false, remainingCredits: 100 };
      const opts = { confirmCredits: 0, sources: ["ebay_browse:ebay_gb_active"] };
      expect(applyBlockers(plan, opts, {})).toEqual(["EBAY_CLIENT_ID and EBAY_CLIENT_SECRET are needed for the eBay live sources"]);
      expect(applyBlockers(plan, opts, { EBAY_CLIENT_ID: "x", EBAY_CLIENT_SECRET: "y" })).toEqual([]);
    });
  });

  it("--apply refuses a source disabled for ingest (MARKET_SOURCES_DISABLED_INGEST); unset changes nothing", () => {
    const plan = { missingSources: [], disabledSources: [], worstCaseCredits: 0, overBudget: false, remainingCredits: 100 };
    const opts = { confirmCredits: 0, sources: ["ebay_browse:ebay_gb_active", "ebay_browse:ebay_us_active"] };
    const keys = { EBAY_CLIENT_ID: "x", EBAY_CLIENT_SECRET: "y" };
    expect(applyBlockers(plan, opts, keys)).toEqual([]);
    expect(applyBlockers(plan, opts, { ...keys, MARKET_SOURCES_DISABLED_INGEST: "ebay_browse:*" })).toEqual([
      "disabled for ingest by MARKET_SOURCES_DISABLED_INGEST: ebay_browse:ebay_gb_active, ebay_browse:ebay_us_active",
    ]);
    expect(applyBlockers(plan, opts, { ...keys, MARKET_SOURCES_DISABLED_INGEST: "soldgraph:*" })).toEqual([]);
    expect(ingestDisabledSources(["soldgraph:ebay_gb_sold", "ebay_browse:ebay_gb_active"], { MARKET_SOURCES_DISABLED_INGEST: " EBAY_BROWSE:* " }))
      .toEqual(["ebay_browse:ebay_gb_active"]);
  });

  it("only takes --confirm-credits with --apply, and checks numbers", () => {
    const base = ["--pinhunt-ids", "PHUK-1", "--sources", "soldgraph:ebay_gb_sold"];
    expect(() => parseCliArgs([...base, "--confirm-credits", "2"])).toThrow(/only goes with --apply/);
    expect(parseCliArgs([...base, "--apply", "--confirm-credits", "2"])).toMatchObject({ apply: true, confirmCredits: 2 });
    expect(() => parseCliArgs([...base, "--queries-per-source", "4"])).toThrow(/1 to 3/);
    expect(() => parseCliArgs([...base, "--sold-ttl-days", "0"])).toThrow();
    expect(() => parseCliArgs([...base, "--bogus", "1"])).toThrow(/Unknown flag/);
  });

  it("takes an optional --query for the probe, 3 to 120 characters", () => {
    expect(parseCliArgs(["probe", "--pinhunt-id", "PHUK-1", "--source", "soldgraph:ebay_gb_sold", "--query", "hatbox ghost pin"]))
      .toMatchObject({ command: "probe", query: "hatbox ghost pin" });
    expect(() => parseCliArgs(["probe", "--pinhunt-id", "PHUK-1", "--source", "soldgraph:ebay_gb_sold", "--query", "ab"])).toThrow(/3 to 120/);
  });

  it("parses probe and purge", () => {
    expect(parseCliArgs(["probe", "--pinhunt-id", "PHUK-1", "--source", "soldgraph:vinted_gb_active"]))
      .toMatchObject({ command: "probe", pinhuntId: "PHUK-1", source: "soldgraph:vinted_gb_active", apply: false });
    expect(parseCliArgs(["purge"])).toEqual({ command: "purge", source: null, apply: false });
    expect(() => parseCliArgs(["purge", "--apply", "--confirm-credits", "1"])).toThrow(/no provider calls/);
    expect(() => parseCliArgs(["delete-everything"])).toThrow(/Unknown command/);
  });
});

// ─── Cache and TTL ───────────────────────────────────────────────────────────

describe("isFresh", () => {
  it("is fresh inside the TTL and stale at or after it", () => {
    expect(isFresh(iso(6.9), 7, NOW)).toBe(true);
    expect(isFresh(iso(7), 7, NOW)).toBe(false);
    expect(isFresh(iso(1.5), 2, NOW)).toBe(true);
    expect(isFresh(iso(2.5), 2, NOW)).toBe(false);
    expect(isFresh(undefined, 7, NOW)).toBe(false);
    expect(isFresh("not a date", 7, NOW)).toBe(false);
  });
});

describe("runRefresh: dry run", () => {
  it("prints the worst-case credits and month budget, and calls and writes nothing", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A", fixturePin("hatbox")), pinRef(UUID_B, "PHUK-B", fixturePin("tink"))]);
    store.budgetStatus.usedCredits = 10;
    const { d, createClient } = deps(store);
    const r = await runRefresh(opts({ pinhuntIds: ["PHUK-A", "PHUK-B", "PHUK-NOPE"], sources: ["soldgraph:ebay_gb_sold", "soldgraph:vinted_gb_active"] }), d);
    expect(r.applied).toBe(false);
    expect(r.plan.worstCaseCredits).toBe(4); // 2 pins × 2 sources × 1 query
    expect(r.plan.remainingCredits).toBe(90);
    expect(r.plan.overBudget).toBe(false);
    expect(r.plan.missingPins).toEqual(["PHUK-NOPE"]);
    expect(createClient).not.toHaveBeenCalled();
    expect(store.upserts).toBe(0);
    expect(store.revalued).toEqual([]);
    const text = formatRefresh(r, opts({ sources: ["soldgraph:ebay_gb_sold", "soldgraph:vinted_gb_active"] }), ON).join("\n");
    expect(text).toMatch(/Worst case: 4 credit/);
    expect(text).toMatch(/10 of 100 credits used/);
    expect(text).toMatch(/--apply --confirm-credits 4/);
  });

  it("counts more queries per source in the worst case", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    const r = await runRefresh(opts({ queriesPerSource: 3 }), deps(store).d);
    expect(r.plan.worstCaseCredits).toBe(3);
  });

  it("reports sources missing or disabled in market_sources", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")], SOURCES.filter(s => s.id !== "soldgraph:vinted_gb_active"));
    const r = await runRefresh(opts({ sources: ["soldgraph:ebay_fr_sold", "soldgraph:vinted_gb_active"] }), deps(store).d);
    expect(r.plan.disabledSources).toEqual(["soldgraph:ebay_fr_sold"]);
    expect(r.plan.missingSources).toEqual(["soldgraph:vinted_gb_active"]);
  });
});

describe("runRefresh: cache", () => {
  it("a fresh stored listing for (pin, source) means no call", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    store.listings.push(storedRow({ last_seen_at: iso(3) }));
    const { client, search } = fakeClient();
    const { d, createClient } = deps(store, client);
    const plan = await runRefresh(opts(), d);
    expect(plan.plan.pins[0].cachedSources).toEqual(["soldgraph:ebay_gb_sold"]);
    expect(plan.plan.worstCaseCredits).toBe(0);

    const r = await runRefresh(opts({ apply: true, confirmCredits: 0 }), d);
    expect(r.applied).toBe(true);
    expect(search).not.toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
    expect(r.creditsSpent).toBe(0);
    // Still revalued from stored evidence.
    expect(store.revalued).toEqual([UUID_A]);
  });

  it("searches again once the TTL has passed (sold 7 days, active 2 days)", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    store.listings.push(storedRow({ last_seen_at: iso(8) }));
    store.listings.push(storedRow({ source_id: "soldgraph:vinted_gb_active", external_id: "v-1", price_kind: "active", sold_date: null, best_offer_accepted: null, last_seen_at: iso(3) }));
    const r = await runRefresh(opts({ sources: ["soldgraph:ebay_gb_sold", "soldgraph:vinted_gb_active"] }), deps(store).d);
    expect(r.plan.pins[0].cachedSources).toEqual([]);
    expect(r.plan.worstCaseCredits).toBe(2);

    // A shorter TTL flag, or a fresher row, flips each one.
    store.listings[1].last_seen_at = iso(1);
    const r2 = await runRefresh(opts({ sources: ["soldgraph:ebay_gb_sold", "soldgraph:vinted_gb_active"], soldTtlDays: 9 }), deps(store).d);
    expect(r2.plan.pins[0].cachedSources.sort()).toEqual(["soldgraph:ebay_gb_sold", "soldgraph:vinted_gb_active"]);
    expect(r2.plan.worstCaseCredits).toBe(0);
  });

  it("an expired row is not a cache hit", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    store.listings.push(storedRow({ last_seen_at: iso(1), expires_at: iso(0.5) }));
    const r = await runRefresh(opts(), deps(store).d);
    expect(r.plan.worstCaseCredits).toBe(1);
  });
});

// ─── Apply ───────────────────────────────────────────────────────────────────

describe("runRefresh: apply", () => {
  it("stores accepted matches and near-misses only, without images or seller data, then revalues", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    const { client, search } = fakeClient();
    const r = await runRefresh(opts({ apply: true, confirmCredits: 1 }), deps(store, client).d);
    expect(r.applied).toBe(true);
    expect(search).toHaveBeenCalledTimes(1);
    expect(r.creditsSpent).toBe(1);
    expect(search.mock.calls[0]).toEqual(["ebay/sold", expect.objectContaining({ country: "uk" }), expect.objectContaining({ pinId: UUID_A, maxPages: 1 })]);

    const byId = Object.fromEntries(store.listings.map(l => [l.external_id, l]));
    expect(Object.keys(byId).sort()).toEqual(["uk-1", "uk-2"]); // the magnet is not stored
    expect(byId["uk-1"]).toMatchObject({ accepted: true, rejection_reason: null, price: 24.99, currency: "GBP", price_kind: "sold", listing_url: "https://www.ebay.co.uk/itm/1" });
    expect(byId["uk-2"]).toMatchObject({ accepted: false, rejection_reason: "edition_size_conflict" });
    expect(byId["uk-2"].parsed).toMatchObject({ edition_size: 500 });
    expect(Date.parse(byId["uk-1"].expires_at!) - NOW).toBe(30 * DAY);
    expect(JSON.stringify(store.listings)).not.toMatch(/SENTINEL|image|seller/i);
    expect(r.pins[0]).toMatchObject({ pinhuntId: "PHUK-A", searchesRun: 1, found: 3, accepted: 1, nearMisses: 1 });
    expect(r.pins[0].rejectedReasons).toMatchObject({ edition_size_conflict: 1 });
    const text = formatRefresh(r, opts({ apply: true, confirmCredits: 1 }), ON).join("\n");
    expect(text).toMatch(/found 3 {2}accepted 1 {2}near-misses 1 {2}turned down .*edition_size_conflict 1/);
    expect(store.revalued).toEqual([UUID_A]);
  });

  it("#1118: SOLDGRAPH_SOLD_COUNT=200 sends count=200 and caps stored near-misses per source, never accepted rows", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    const near = Array.from({ length: 30 }, (_, i) => ({
      item_id: `near-${i}`, title: `Disney Hatbox Ghost pin LE 500 Haunted Mansion 50th #${i}`, price: 40, currency: "GBP",
      sold_date: "2026-10-09T10:00:00Z", best_offer_accepted: false,
    }));
    const { client, search } = fakeClient([SOLD_ROWS[0], ...near]);
    const env = { ...ON, SOLDGRAPH_SOLD_COUNT: "200", MARKET_NEAR_MISS_CAP: "5" } as NodeJS.ProcessEnv;
    const r = await runRefresh(opts({ apply: true, confirmCredits: 1 }), deps(store, client, env).d);
    expect(search.mock.calls[0][1]).toMatchObject({ count: 200, q: expect.any(String) });
    expect(store.listings.filter(l => l.accepted)).toHaveLength(1);
    expect(store.listings.filter(l => !l.accepted)).toHaveLength(5);
    expect(r.pins[0]).toMatchObject({ accepted: 1, nearMisses: 5, nearMissesCapped: 25 });
  });

  it("#1118: by default no count is sent and every near-miss is stored (unchanged)", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    const near = Array.from({ length: 30 }, (_, i) => ({
      item_id: `near-${i}`, title: `Disney Hatbox Ghost pin LE 500 Haunted Mansion 50th #${i}`, price: 40, currency: "GBP",
      sold_date: "2026-10-09T10:00:00Z", best_offer_accepted: false,
    }));
    const { client, search } = fakeClient([SOLD_ROWS[0], ...near]);
    const r = await runRefresh(opts({ apply: true, confirmCredits: 1 }), deps(store, client).d);
    expect(search.mock.calls[0][1]).not.toHaveProperty("count");
    expect(store.listings.filter(l => !l.accepted)).toHaveLength(30);
    expect(r.pins[0].nearMissesCapped).toBeUndefined();
  });

  it("upserts on (source, item, pin): a second run updates last_seen_at instead of adding rows", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    const { client } = fakeClient();
    await runRefresh(opts({ apply: true, confirmCredits: 1 }), deps(store, client).d);
    const first = store.listings.find(l => l.external_id === "uk-1")!.first_seen_at;
    const later = { ...deps(store, client).d, now: () => NOW + 8 * DAY };
    await runRefresh(opts({ apply: true, confirmCredits: 1 }), later);
    expect(store.listings.filter(l => l.external_id === "uk-1")).toHaveLength(1);
    const row = store.listings.find(l => l.external_id === "uk-1")!;
    expect(row.first_seen_at).toBe(first);
    expect(row.last_seen_at).toBe(new Date(NOW + 8 * DAY).toISOString());
  });

  it("runs an identical search once for two pins, and keeps a shared listing on one pin only", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A"), pinRef(UUID_B, "PHUK-B")]);
    const { client, search } = fakeClient();
    const d = deps(store, client).d;
    const plan = await runRefresh(opts({ pinhuntIds: ["PHUK-A", "PHUK-B"] }), d);
    expect(plan.plan.uniqueSearches).toBe(1);
    expect(plan.plan.sharedSearches).toBe(1);
    expect(plan.plan.worstCaseCredits).toBe(1);

    const r = await runRefresh(opts({ pinhuntIds: ["PHUK-A", "PHUK-B"], apply: true, confirmCredits: 1 }), d);
    expect(search).toHaveBeenCalledTimes(1);
    expect(r.pins.map(p => [p.searchesRun, p.sharedSearches])).toEqual([[1, 0], [0, 1]]);
    const accepted = store.listings.filter(l => l.external_id === "uk-1" && l.accepted);
    expect(accepted.map(l => l.pin_id)).toEqual([UUID_A]);
    expect(r.pins[1]).toMatchObject({ droppedAsDuplicate: 1, accepted: 0 });
  });

  it("moves a stored duplicate off a worse-matching pin and revalues that pin", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    store.listings.push(storedRow({ pin_id: UUID_C, external_id: "uk-1", match_score: 1, last_seen_at: iso(10) }));
    const { client } = fakeClient();
    const r = await runRefresh(opts({ apply: true, confirmCredits: 1 }), deps(store, client).d);
    expect(store.deleted).toEqual([{ pinUuid: UUID_C, sourceId: "soldgraph:ebay_gb_sold", externalId: "uk-1" }]);
    expect(store.listings.filter(l => l.external_id === "uk-1").map(l => l.pin_id)).toEqual([UUID_A]);
    expect(r.otherPinsRevalued).toBe(1);
    expect(store.revalued).toEqual([UUID_A, UUID_C]);
  });

  it("keeps the stored duplicate if storing the better match fails", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    store.listings.push(storedRow({ pin_id: UUID_C, external_id: "uk-1", match_score: 1, last_seen_at: iso(10) }));
    store.upsertListings = async () => { throw new Error("db down"); };
    const { client } = fakeClient();
    await expect(runRefresh(opts({ apply: true, confirmCredits: 1 }), deps(store, client).d)).rejects.toThrow("db down");
    expect(store.deleted).toEqual([]);
    expect(store.listings.filter(l => l.external_id === "uk-1").map(l => l.pin_id)).toEqual([UUID_C]);
  });

  it("does not store a match that a stored row on another pin beats", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    store.listings.push(storedRow({ pin_id: UUID_C, external_id: "uk-1", match_score: 999, last_seen_at: iso(10) }));
    const { client } = fakeClient();
    const r = await runRefresh(opts({ apply: true, confirmCredits: 1 }), deps(store, client).d);
    expect(store.listings.filter(l => l.external_id === "uk-1").map(l => l.pin_id)).toEqual([UUID_C]);
    expect(r.pins[0].droppedAsDuplicate).toBe(1);
  });
});

describe("runRefresh: budget and confirmation", () => {
  it("stops before any call when the worst case is over the month's remaining budget", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A"), pinRef(UUID_B, "PHUK-B", fixturePin("tink"))]);
    store.budgetStatus.usedCredits = 99;
    const { client, search } = fakeClient();
    const { d, createClient } = deps(store, client);
    const r = await runRefresh(opts({ pinhuntIds: ["PHUK-A", "PHUK-B"], apply: true, confirmCredits: 2 }), d);
    expect(r.plan.overBudget).toBe(true);
    expect(r.applied).toBe(false);
    expect(r.blockers.join("\n")).toMatch(/more than the 1 left/);
    expect(createClient).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
    expect(store.upserts).toBe(0);
    expect(await executeRefreshCli(opts({ pinhuntIds: ["PHUK-A", "PHUK-B"], apply: true, confirmCredits: 2 }), { store, env: ON, now: () => NOW, print: () => {} })).toBe(1);
  });

  it("needs --confirm-credits equal to the worst case, the kill switch and a key", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    const { client, search } = fakeClient();
    const missing = await runRefresh(opts({ apply: true }), deps(store, client).d);
    expect(missing.blockers).toContain("--confirm-credits 1 is required with --apply");
    const wrong = await runRefresh(opts({ apply: true, confirmCredits: 5 }), deps(store, client).d);
    expect(wrong.blockers.join()).toMatch(/must equal the worst case shown \(1\)/);
    const off = await runRefresh(opts({ apply: true, confirmCredits: 1 }), deps(store, client, { SOLDGRAPH_API_KEY: "x" }).d);
    expect(off.blockers.join()).toMatch(/SOLDGRAPH_ENABLED/);
    const noKey = await runRefresh(opts({ apply: true, confirmCredits: 1 }), deps(store, client, { SOLDGRAPH_ENABLED: "true" }).d);
    expect(noKey.blockers.join()).toMatch(/SOLDGRAPH_API_KEY is not set/);
    const disabled = await runRefresh(opts({ sources: ["soldgraph:ebay_fr_sold"], apply: true, confirmCredits: 1 }), deps(store, client).d);
    expect(disabled.blockers.join()).toMatch(/not enabled/);
    expect(search).not.toHaveBeenCalled();
  });

  it("stops the whole run when the client refuses on budget mid-run, keeping what it found", async () => {
    const pins = [pinRef(UUID_A, "PHUK-A"), pinRef(UUID_B, "PHUK-B", fixturePin("tink")), pinRef(UUID_C, "PHUK-C", fixturePin("steamboat"))];
    const store = new FakeStore(pins);
    const { client, search } = fakeClient(SOLD_ROWS, { failOn: 2 });
    const r = await runRefresh(opts({ pinhuntIds: ["PHUK-A", "PHUK-B", "PHUK-C"], apply: true, confirmCredits: 3 }), deps(store, client).d);
    expect(r.stoppedBy).toBe("budget");
    expect(search).toHaveBeenCalledTimes(2);
    expect(r.pins.map(p => p.pinhuntId)).toEqual(["PHUK-A", "PHUK-B"]);
    expect(store.listings.some(l => l.pin_id === UUID_A && l.accepted)).toBe(true);
    expect(store.revalued).toEqual([UUID_A, UUID_B]);
  });

  it("never sends more paid searches than confirmed", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    const { client, search } = fakeClient();
    // Two queries per source would be the plan; confirm matches, the run spends exactly that.
    const r = await runRefresh(opts({ queriesPerSource: 2, apply: true, confirmCredits: 2 }), deps(store, client).d);
    expect(search.mock.calls.length).toBeLessThanOrEqual(2);
    expect(r.creditsSpent).toBe(search.mock.calls.length);
  });
});

describe("resolveCrossPinDuplicates", () => {
  const k = (pinUuid: string, externalId = "x", sourceId = "s:a") => ({ pinUuid, sourceId, externalId });
  it("keeps the best score, prefers the stored row on a tie, ignores the same pin's stored row", () => {
    const d = resolveCrossPinDuplicates(
      [{ ...k(UUID_A), score: 70 }, { ...k(UUID_B), score: 90 }],
      [{ ...k(UUID_C), matchScore: 80 }, { ...k(UUID_B), matchScore: 10 }],
    );
    expect([...d.dropRun]).toEqual([`${UUID_A}|s:a|x`]);
    expect(d.deleteStored).toEqual([k(UUID_C)]);
    const tie = resolveCrossPinDuplicates([{ ...k(UUID_A), score: 80 }], [{ ...k(UUID_C), matchScore: 80 }]);
    expect([...tie.dropRun]).toEqual([`${UUID_A}|s:a|x`]);
    expect(tie.deleteStored).toEqual([]);
  });
});

describe("runRefresh: retention (#446)", () => {
  const noLimit = () => SOURCES.map(s => (s.provider === "soldgraph" ? { ...s, retentionDays: null } : s));

  it("never purges, and stores no expiry for a source with unlimited retention", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")], noLimit());
    // An old row with no expiry is still there after the run.
    store.listings.push(storedRow({ external_id: "kept-old", sold_date: iso(300), last_seen_at: iso(300), expires_at: null }));
    const { client } = fakeClient();
    const r = await runRefresh(opts({ apply: true, confirmCredits: 1 }), deps(store, client).d);
    expect(r.applied).toBe(true);
    expect(store.purged).toEqual([]);
    const byId = Object.fromEntries(store.listings.map(l => [l.external_id, l]));
    expect(byId["kept-old"]).toBeDefined();
    expect(byId["uk-1"].expires_at).toBeNull();
  });

  it("a recent row with no expiry is a cache hit", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")], noLimit());
    store.listings.push(storedRow({ last_seen_at: iso(1), expires_at: null }));
    const r = await runRefresh(opts(), deps(store).d);
    expect(r.plan.worstCaseCredits).toBe(0);
  });
});

// ─── Purge ───────────────────────────────────────────────────────────────────

describe("runPurge", () => {
  // As after migration 055: Soldgraph has no age-based expiry; eBay Browse keeps a limit.
  const RETENTION_SOURCES: SourceRow[] = [
    { id: "soldgraph:ebay_gb_sold", provider: "soldgraph", market: "UK", evidenceType: "sold", enabled: true, retentionDays: null },
    // A Soldgraph source still showing a limit (055 not applied yet): kept all the same.
    { id: "soldgraph:vinted_gb_active", provider: "soldgraph", market: "UK", evidenceType: "active", enabled: true, retentionDays: 14 },
    { id: "ebay_browse:ebay_gb_active", provider: "ebay_browse", market: "UK", evidenceType: "active", enabled: false, retentionDays: 30 },
  ];
  const browse = (over: Partial<StoredRow>) =>
    storedRow({ source_id: "ebay_browse:ebay_gb_active", price_kind: "active", sold_date: null, best_offer_accepted: null, site: null, location_filter: null, displayed_currency: null, ...over });

  it("never deletes rows of a source with unlimited retention, only rows of sources with a limit", async () => {
    const store = new FakeStore([], RETENTION_SOURCES);
    store.listings.push(
      storedRow({ external_id: "sold-400-days", sold_date: iso(400), last_seen_at: iso(400), expires_at: null }),
      storedRow({ source_id: "soldgraph:vinted_gb_active", external_id: "vinted-old", price_kind: "active", sold_date: null, best_offer_accepted: null, last_seen_at: iso(60), expires_at: iso(46) }),
      browse({ external_id: "browse-old", last_seen_at: iso(40), expires_at: iso(10) }),
      browse({ external_id: "browse-fresh", last_seen_at: iso(1), expires_at: new Date(NOW + 29 * DAY).toISOString() }),
    );
    const dry = await runPurge({ command: "purge", source: null, apply: false }, deps(store).d);
    expect(dry).toEqual({
      applied: false,
      expired: [{ sourceId: "ebay_browse:ebay_gb_active", count: 1 }],
      kept: ["soldgraph:ebay_gb_sold", "soldgraph:vinted_gb_active"],
    });
    expect(store.purged).toEqual([]);

    const all = await runPurge({ command: "purge", source: null, apply: true }, deps(store).d);
    expect(all.deleted).toBe(1);
    // Never purge_market_listings(NULL): only the source with a limit is passed.
    expect(store.purged).toEqual(["ebay_browse:ebay_gb_active"]);
    expect(store.listings.map(l => l.external_id).sort()).toEqual(["browse-fresh", "sold-400-days", "vinted-old"]);

    const one = await runPurge({ command: "purge", source: "soldgraph:ebay_gb_sold", apply: true }, deps(store).d);
    expect(one).toEqual({ applied: true, expired: [], kept: ["soldgraph:ebay_gb_sold"], deleted: 0 });
    expect(store.purged).toEqual(["ebay_browse:ebay_gb_active"]);
    expect(store.listings).toHaveLength(3);
  });

  it("explains in its output that unlimited-retention sources are kept", async () => {
    const store = new FakeStore([], RETENTION_SOURCES);
    const text = formatPurge(await runPurge({ command: "purge", source: null, apply: false }, deps(store).d)).join("\n");
    expect(text).toContain("Kept, no age-based expiry: soldgraph:ebay_gb_sold, soldgraph:vinted_gb_active");
    expect(text).toMatch(/unlimited retention/);
    expect(text).toContain("purge_market_listings('<source>', true)");
  });

  it("accepts any market source id for --source, and rejects malformed ones", () => {
    expect(parseCliArgs(["purge", "--source", "ebay_browse:ebay_gb_active"])).toEqual({ command: "purge", source: "ebay_browse:ebay_gb_active", apply: false });
    expect(() => parseCliArgs(["purge", "--source", "Bad Source"])).toThrow(/Not a market source id/);
  });

  it("counts expired rows of limited sources in a dry run and deletes them only with --apply", async () => {
    const store = new FakeStore([], RETENTION_SOURCES.map(s => ({ ...s, provider: "ebay_browse" })));
    store.listings.push(
      storedRow({ external_id: "fresh" }),
      storedRow({ external_id: "expired", expires_at: iso(1) }),
      // Retention shortened since: 14 days for Vinted, seen 20 days ago.
      storedRow({ source_id: "soldgraph:vinted_gb_active", external_id: "old", price_kind: "active", sold_date: null, best_offer_accepted: null, last_seen_at: iso(20), expires_at: new Date(NOW + DAY).toISOString() }),
    );
    // soldgraph:ebay_gb_sold has retention null here, so "expired" is kept.
    const dry = await runPurge({ command: "purge", source: null, apply: false }, deps(store).d);
    expect(dry.applied).toBe(false);
    expect(dry.expired.reduce((n, e) => n + e.count, 0)).toBe(1);
    expect(store.purged).toEqual([]);
    expect(store.listings).toHaveLength(3);

    const one = await runPurge({ command: "purge", source: "soldgraph:vinted_gb_active", apply: true }, deps(store).d);
    expect(one.deleted).toBe(1);
    expect(store.purged).toEqual(["soldgraph:vinted_gb_active"]);
    const all = await runPurge({ command: "purge", source: null, apply: true }, deps(store).d);
    expect(all.deleted).toBe(0);
    expect(store.listings.map(l => l.external_id)).toEqual(["fresh", "expired"]);
  });
});

// ─── Probe ───────────────────────────────────────────────────────────────────

describe("describeFields", () => {
  it("reports names and types only, never values", () => {
    const report = describeFields([
      SOLD_ROWS[0],
      { ...SOLD_ROWS[1], "SELLER_SENTINEL@example.com": 1, "has space": "x" },
      "not a row",
    ]);
    const text = JSON.stringify(report);
    expect(text).not.toMatch(/SENTINEL|ebayimg|24\.99|Hatbox/);
    expect(report.rows).toBe(2);
    expect(report.hiddenKeys).toBe(2);
    expect(report.fields.find(f => f.name === "price")).toEqual({ name: "price", types: ["number", "object"], present: 2, nested: ["currency", "value"] });
    expect(report.fields.find(f => f.name === "seller")?.nested).toEqual(["username"]);
  });
});

describe("runProbe", () => {
  const probe = (over = {}) => ({ command: "probe" as const, pinhuntId: "PHUK-A", source: "soldgraph:ebay_gb_sold", apply: false, confirmCredits: null, ...over });

  it("dry run shows the route, query and budget, and makes no call", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    const { client, search } = fakeClient();
    const r = await runProbe(probe(), deps(store, client).d);
    expect(r).toMatchObject({ applied: false, route: "ebay/sold", country: "uk", pinFound: true, remainingCredits: 100 });
    expect(r.query).toMatch(/Hatbox Ghost/);
    expect(search).not.toHaveBeenCalled();
  });

  it("runs exactly one one-page search with --apply --confirm-credits 1 and prints field names only", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    const { client, search } = fakeClient();
    const r = await runProbe(probe({ apply: true, confirmCredits: 1 }), deps(store, client).d);
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0][2]).toMatchObject({ maxPages: 1, pinId: UUID_A });
    expect(r).toMatchObject({ applied: true, mapped: 3, matchAccepted: 1 });
    expect(r.matchRejected).toMatchObject({ edition_size_conflict: 1 });
    const text = formatProbe(r).join("\n");
    expect(text).toMatch(/item_id: string/);
    expect(text).toMatch(/Adapter: 3 row\(s\) mapped, \d+ with a price, \d+ with a sold date/);
    expect(text).not.toMatch(/SENTINEL|ebayimg|24\.99|Haunted Mansion 50th|uk-1/);
    expect(store.upserts).toBe(0);
  });

  it("searches a --query instead of the pin's title, and prints the response keys", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    const search = vi.fn(async (_route: string, _params?: unknown, _opts?: unknown) => ({
      rows: [], pages: 1, truncated: false, requestIds: [],
      responseKeys: { body: ["status:string", "result:object"], result: ["listings:array(3)"] },
    }));
    const r = await runProbe(probe({ apply: true, confirmCredits: 1, query: "hatbox ghost pin" }), deps(store, { search } as unknown as SoldgraphClient).d);
    expect(search.mock.calls[0][1]).toMatchObject({ q: "hatbox ghost pin" });
    const text = formatProbe(r).join("\n");
    expect(text).toMatch(/Query: hatbox ghost pin/);
    expect(text).toMatch(/Result keys: listings:array\(3\)/);
  });

  it("shows only the shape of sold dates it couldn't read, never the text", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    const row = (id: string, sold_date: unknown, sold_date_text: unknown) =>
      ({ item_id: id, title: "Disney Hatbox Ghost pin LE 2000", price: "£20.00", sold_date, sold_date_text });
    const search = vi.fn(async () => ({
      rows: [
        row("u1", null, "Sold\u00a0Seller42 21 Nov 2026 ago"),
        row("u2", null, "Sold\u00a0Seller42 21 Nov 2026 ago"),
        row("u3", null, null),
        row("u4", null, "Sold 1 Oct 2026"),
      ],
      pages: 1, truncated: false, requestIds: [],
    }));
    const r = await runProbe(probe({ apply: true, confirmCredits: 1 }), deps(store, { search } as unknown as SoldgraphClient).d);
    expect(r.dropped).toEqual({ missing_sold_date: 3 });
    expect(r.undatedShapes).toEqual({
      'sold_date null, sold_date_text "sold<U+00A0>xxxxxx99 99 nov 9999 ago"': 2,
      "sold_date null, sold_date_text null": 1,
    });
    const text = formatProbe(r).join("\n");
    expect(text).toMatch(/Rows without a readable sold date/);
    expect(text).not.toMatch(/Seller42/);
  });

  it("dateTextShape keeps date words and hides everything else", () => {
    expect(dateTextShape("Vendu le 3 août 2026")).toBe('"vendu le 9 aout 9999"');
    expect(dateTextShape("Sold by Alice 21/11/2026")).toBe('"sold xx xxxxx 99/99/9999"');
    expect(dateTextShape(1790000000)).toBe("number");
    expect(dateTextShape(undefined)).toBe("undefined");
    expect(dateTextShape("x".repeat(200)).length).toBeLessThanOrEqual(62);
  });

  it("refuses without confirmation, kill switch or budget", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    store.budgetStatus.usedCredits = 100;
    const { client, search } = fakeClient();
    const r = await runProbe(probe({ apply: true, confirmCredits: 2 }), deps(store, client, {}).d);
    expect(r.applied).toBe(false);
    expect(r.blockers.join("\n")).toMatch(/SOLDGRAPH_ENABLED[\s\S]*no credits left[\s\S]*--confirm-credits 1/);
    expect(search).not.toHaveBeenCalled();
  });
});

// ─── Usage report ────────────────────────────────────────────────────────────

describe("runUsageReport", () => {
  it("groups credits and calls by month and route, with what is left", async () => {
    const store = new FakeStore([]);
    store.budgetStatus = { usedCredits: 3, requests: 4, limitCredits: 100, hardStop: true, origin: "default" };
    store.usage = [
      { month: "2026-10", route: "ebay/sold", status: "complete", credits: 1 },
      { month: "2026-10", route: "ebay/sold", status: "complete", credits: 1 },
      { month: "2026-10", route: "vinted/search", status: "failed", credits: 0 },
      { month: "2026-10", route: "vinted/search", status: "complete", credits: 1 },
      { month: "2026-09", route: "ebay/sold", status: "complete", credits: 1 },
    ];
    const months = await runUsageReport({ months: 2, usdPerCredit: 0.0045 }, deps(store).d);
    expect(months.map(m => m.month)).toEqual(["2026-09", "2026-10"]);
    expect(months[1]).toMatchObject({ credits: 3, requests: 4, remainingCredits: 97, estimatedUsd: 0.01 });
    expect(months[1].byRoute).toEqual([
      { route: "ebay/sold", credits: 2, requests: 2, failed: 0 },
      { route: "vinted/search", credits: 1, requests: 2, failed: 1 },
    ]);
  });
});

// ─── Region provenance (SG-13, #450) ─────────────────────────────────────────

describe("region-true eBay sold evidence (#450)", () => {
  const ROW_WITH_LOCATION = {
    ...SOLD_ROWS[0], location_text: "Little Whinging, Surrey, United Kingdom", seller_text: "SELLERNAME-SENTINEL (12) 100%",
  };

  it("the dry run states the filter each source sends", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    const sources = ["soldgraph:ebay_gb_sold", "soldgraph:vinted_gb_active"];
    const r = await runRefresh(opts({ sources }), deps(store).d);
    expect(r.plan.filters).toEqual([
      { sourceId: "soldgraph:ebay_gb_sold", itemLocation: "domestic" },
      { sourceId: "soldgraph:vinted_gb_active", itemLocation: null },
    ]);
    const text = formatRefresh(r, opts({ sources }), ON).join("\n");
    expect(text).toMatch(/soldgraph:ebay_gb_sold: item_location=domestic/);
    expect(text).toMatch(/soldgraph:vinted_gb_active: no item_location filter/);
  });

  it("a fresh row stored without the domestic filter is not a cache hit", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    store.listings.push(storedRow({ last_seen_at: iso(1), location_filter: null, site: null, displayed_currency: null }));
    const r = await runRefresh(opts(), deps(store).d);
    expect(store.lastSeenFilters[0]?.get("soldgraph:ebay_gb_sold")).toBe("domestic");
    expect(r.plan.pins[0].cachedSources).toEqual([]);
    expect(r.plan.worstCaseCredits).toBe(1);
  });

  it("searches with item_location=domestic and stores the country only", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    const { client, search } = fakeClient([ROW_WITH_LOCATION, SOLD_ROWS[1]]);
    const r = await runRefresh(opts({ apply: true, confirmCredits: 1 }), deps(store, client).d);
    expect(r.applied).toBe(true);
    expect(search.mock.calls[0][1]).toMatchObject({ country: "uk", item_location: "domestic" });
    const row = store.listings.find(l => l.external_id === "uk-1")!;
    expect(row).toMatchObject({
      site: "uk", location_filter: "domestic", item_country: "GB", displayed_currency: "GBP", price_is_converted: null,
    });
    expect(JSON.stringify(store.listings)).not.toMatch(/Whinging|Surrey|SELLERNAME|SENTINEL|location_text|seller/i);
  });

  it("the probe sends the same filter and reports parsed countries as counts only", async () => {
    const store = new FakeStore([pinRef(UUID_A, "PHUK-A")]);
    const { client, search } = fakeClient([ROW_WITH_LOCATION, SOLD_ROWS[1], SOLD_ROWS[2]]);
    const probe = { command: "probe" as const, pinhuntId: "PHUK-A", source: "soldgraph:ebay_gb_sold", apply: true, confirmCredits: 1 };
    const r = await runProbe(probe, deps(store, client).d);
    expect(search.mock.calls[0][1]).toMatchObject({ country: "uk", item_location: "domestic" });
    expect(r.itemLocation).toBe("domestic");
    expect(r.itemCountries).toEqual({ GB: 1, unknown: 2 });
    const text = formatProbe(r).join("\n");
    expect(text).toMatch(/country=uk, item_location=domestic/);
    expect(text).toMatch(/Item country \(parsed from location, counts only\): unknown 2, GB 1\./);
    expect(text).not.toMatch(/Whinging|Surrey|SELLERNAME/);
  });
});

// ─── creditCeiling (on-demand price requests only) ───────────────────────────

describe("applyBlockers with creditCeiling", () => {
  const plan = { missingSources: [], disabledSources: [], worstCaseCredits: 2, overBudget: false, remainingCredits: 50 };

  it("allows a worst case at or under the ceiling without --confirm-credits", () => {
    expect(applyBlockers(plan, { confirmCredits: null, creditCeiling: 2 }, ON)).toEqual([]);
    expect(applyBlockers({ ...plan, worstCaseCredits: 0 }, { confirmCredits: null, creditCeiling: 2 }, ON)).toEqual([]);
  });

  it("refuses a worst case over the ceiling, or a ceiling that isn't a whole number", () => {
    expect(applyBlockers({ ...plan, worstCaseCredits: 3 }, { confirmCredits: null, creditCeiling: 2 }, ON))
      .toEqual(["worst case 3 credit(s) is more than the 2 allowed for this run"]);
    expect(applyBlockers(plan, { confirmCredits: null, creditCeiling: 1.5 }, ON)).toEqual(["credit ceiling must be a whole number of credits"]);
    expect(applyBlockers(plan, { confirmCredits: null, creditCeiling: -1 }, ON)).toEqual(["credit ceiling must be a whole number of credits"]);
  });

  it("still applies every other blocker", () => {
    const out = applyBlockers({ ...plan, overBudget: true, remainingCredits: 1 }, { confirmCredits: null, creditCeiling: 2 }, { ...ON, SOLDGRAPH_ENABLED: "false" });
    expect(out).toEqual(expect.arrayContaining([
      'SOLDGRAPH_ENABLED is not "true" for this command',
      "worst case 2 credit(s) is more than the 1 left this month",
    ]));
  });

  it("leaves the CLI rule unchanged: without a ceiling, --confirm-credits must equal the worst case", () => {
    expect(applyBlockers(plan, { confirmCredits: null }, ON)).toEqual(["--confirm-credits 2 is required with --apply"]);
    expect(applyBlockers(plan, { confirmCredits: 3 }, ON)).toEqual(["--confirm-credits must equal the worst case shown (2), not 3"]);
    expect(applyBlockers(plan, { confirmCredits: 2 }, ON)).toEqual([]);
    expect(parseCliArgs(["--pinhunt-ids", "PHUK-1", "--sources", "soldgraph:ebay_gb_sold"])).not.toHaveProperty("creditCeiling");
  });
});
