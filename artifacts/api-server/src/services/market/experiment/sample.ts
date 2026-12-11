/**
 * Experiment sample builder (#1118 part 3): strata, a seeded stratified
 * draw, a read-only database wrapper and the catalogue reads. Writes nothing:
 * every database call goes through readOnlyDb, which throws on anything but
 * a select.
 */
import type { CataloguePin } from "@workspace/pin-repository";
import { createSupabasePinRepository } from "@workspace/pin-repository";
import { shortKeywordQuery } from "../queries";
import { seededShuffle, type SampleFile, type SampleMarket, type SamplePin } from "./core";

// ─── Read-only client ────────────────────────────────────────────────────────

export class ReadOnlyViolation extends Error {
  constructor(what: string) {
    super(`read-only experiment client: ${what} is not allowed`);
    this.name = "ReadOnlyViolation";
  }
}

const WRITE_METHODS = new Set(["insert", "upsert", "update", "delete"]);
const BLOCKED_CLIENT_PROPS = new Set(["rpc", "storage", "functions", "channel", "removeChannel", "removeAllChannels", "auth"]);

/** Wrap a supabase-js client so only `from(table).select(...)` works; anything else throws. */
export function readOnlyDb<T extends object>(db: T): T {
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && BLOCKED_CLIENT_PROPS.has(prop)) throw new ReadOnlyViolation(prop);
      if (prop === "from") {
        return (table: string) => {
          const builder = (target as unknown as { from(t: string): object }).from(table);
          return new Proxy(builder, {
            get(b, p, r) {
              if (typeof p === "string" && WRITE_METHODS.has(p)) throw new ReadOnlyViolation(`${p} on ${table}`);
              const v = Reflect.get(b, p, r);
              return typeof v === "function" ? v.bind(b) : v;
            },
          });
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

// ─── Strata ──────────────────────────────────────────────────────────────────

export interface LightPin {
  uuid: string;
  pinhuntId: string;
  title: string;
  collection: string;
  origin: string;
  edition: string;
  le: number | null;
  year: number | null;
}

export interface DemandSignals {
  /** pins.id in any user's collection, ISO or For Trade list. */
  collected: Set<string>;
  /** pins.id with an accepted live eBay US listing. */
  liveUs: Set<string>;
  /** pins.id with an accepted live eBay UK listing. */
  liveUk: Set<string>;
  /** pins.id with an authorised-seller photo (seller stock). */
  sellerStock: Set<string>;
  /** pins.id searched on Soldgraph before (a market_price_requests row). */
  searched: Set<string>;
}

export const isParis = (p: Pick<LightPin, "origin">) => /disneyland\s+(?:resort\s+)?paris|\bdlp\b|\bdlrp\b/i.test(p.origin);
export const isUkOrigin = (p: Pick<LightPin, "origin">) => /disney\s*store\s*uk|\bds\s*uk\b|\buk\b|united kingdom/i.test(p.origin);
const isAsiaPark = (p: Pick<LightPin, "origin">) => /tokyo|\btdr\b|\btdl\b|\btds\b|shanghai|\bsdr\b|hong\s*kong|\bhkdl\b/i.test(p.origin);

function asCatalogue(p: LightPin): CataloguePin {
  return {
    id: p.pinhuntId, title: p.title, brand: "Disney", collection: p.collection, origin: p.origin, edition: p.edition,
    limitedEditionSize: p.le ?? undefined, releaseYear: p.year ?? undefined,
    characters: [], categories: [], externalIdentifiers: {}, status: "active", isUserSubmitted: false,
  };
}

/** Every stratum tag for one pin. */
export function strataTags(p: LightPin, s: DemandSignals): string[] {
  const tags: string[] = [];
  const popularUs = s.collected.has(p.uuid) || s.liveUs.has(p.uuid) || s.sellerStock.has(p.uuid);
  const popularUk = s.liveUk.has(p.uuid) || s.sellerStock.has(p.uuid);
  if (popularUs) tags.push("popular");
  if (popularUk) tags.push("popular_uk");
  if (p.year !== null && p.year >= 2025) tags.push("recent");
  if (p.year !== null && p.year <= 2019) tags.push("older");
  if (p.le !== null && p.le > 0 && p.le <= 3000 && !/\blr\b|limited release/i.test(p.edition)) tags.push("le_small");
  if (/loungefly/i.test(`${p.origin} ${p.collection}`)) tags.push("loungefly");
  if (isParis(p)) tags.push("paris");
  if (isUkOrigin(p)) tags.push("uk_origin");
  if (/mystery|blind/i.test(p.collection)) {
    const q = shortKeywordQuery(asCatalogue(p));
    if (q && q.split(" ").length <= 2) tags.push("mystery_short");
  }
  tags.push(s.searched.has(p.uuid) ? "searched" : "never_searched");
  return tags;
}

export interface StratumSpec {
  name: string;
  market: SampleMarket;
  /** The tag a pin needs. */
  tag: string;
  n: number;
}

/** 200 US + 50 UK (#1118). A pin is drawn for one stratum only, in this order. */
export const DEFAULT_ALLOCATION: readonly StratumSpec[] = [
  { name: "popular", market: "US", tag: "popular", n: 40 },
  { name: "recent_2025_26", market: "US", tag: "recent", n: 40 },
  { name: "older_2019_or_before", market: "US", tag: "older", n: 30 },
  { name: "le_3000_or_less", market: "US", tag: "le_small", n: 30 },
  { name: "loungefly", market: "US", tag: "loungefly", n: 25 },
  { name: "mystery_1_2_word_title", market: "US", tag: "mystery_short", n: 25 },
  { name: "paris_on_us", market: "US", tag: "paris", n: 10 },
  { name: "paris", market: "UK", tag: "paris", n: 25 },
  { name: "uk_origin", market: "UK", tag: "uk_origin", n: 15 },
  { name: "popular_uk", market: "UK", tag: "popular_uk", n: 10 },
];

/** Pins usable for a market: US strata leave out Paris/UK/Asian-park pins (except the Paris-on-US stratum). */
function eligible(p: LightPin, spec: StratumSpec): boolean {
  if (!shortKeywordQuery(asCatalogue(p))) return false;
  if (spec.market === "US" && spec.tag !== "paris") return !isParis(p) && !isUkOrigin(p) && !isAsiaPark(p);
  return true;
}

export interface DrawnPin {
  light: LightPin;
  market: SampleMarket;
  stratum: string;
  tags: string[];
  searchedBefore: boolean;
}

/**
 * Seeded stratified draw: per stratum, half already-searched and half
 * never-searched (topped up from the other half when one runs short).
 * Deterministic for a given candidate list and seed.
 */
export function drawSample(
  candidates: readonly LightPin[],
  signals: DemandSignals,
  seed: string,
  allocation: readonly StratumSpec[] = DEFAULT_ALLOCATION,
): { drawn: DrawnPin[]; shortfalls: Array<{ stratum: string; wanted: number; got: number }> } {
  const sorted = [...candidates].sort((a, b) => a.pinhuntId.localeCompare(b.pinhuntId));
  const tagged = sorted.map(p => ({ p, tags: strataTags(p, signals) }));
  const taken = new Set<string>();
  const drawn: DrawnPin[] = [];
  const shortfalls: Array<{ stratum: string; wanted: number; got: number }> = [];
  for (const spec of allocation) {
    const pool = tagged.filter(t => t.tags.includes(spec.tag) && !taken.has(t.p.uuid) && eligible(t.p, spec));
    const searched = seededShuffle(pool.filter(t => t.tags.includes("searched")), `${seed}|${spec.name}|s`);
    const fresh = seededShuffle(pool.filter(t => !t.tags.includes("searched")), `${seed}|${spec.name}|n`);
    const half = Math.ceil(spec.n / 2);
    let pick = [...searched.slice(0, Math.floor(spec.n / 2)), ...fresh.slice(0, half)];
    if (pick.length < spec.n) {
      const rest = [...searched.slice(Math.floor(spec.n / 2)), ...fresh.slice(half)];
      pick = [...pick, ...rest.slice(0, spec.n - pick.length)];
    }
    if (pick.length < spec.n) shortfalls.push({ stratum: spec.name, wanted: spec.n, got: pick.length });
    for (const t of pick) {
      taken.add(t.p.uuid);
      drawn.push({ light: t.p, market: spec.market, stratum: spec.name, tags: t.tags, searchedBefore: t.tags.includes("searched") });
    }
  }
  return { drawn, shortfalls };
}

// ─── Reads (production allowed: select only) ─────────────────────────────────

type Row = Record<string, unknown>;
interface SelectBuilder extends PromiseLike<{ data: Row[] | null; error: { message: string } | null }> {
  eq(c: string, v: unknown): SelectBuilder;
  gt(c: string, v: unknown): SelectBuilder;
  in(c: string, v: unknown[]): SelectBuilder;
  order(c: string, o?: { ascending: boolean }): SelectBuilder;
  limit(n: number): SelectBuilder;
  range(a: number, b: number): SelectBuilder;
}
export interface ReadDb {
  from(table: string): { select(cols: string): SelectBuilder };
}

export interface LoadOptions {
  pageSize?: number;
  /** Pause between pages, to be gentle on Disk IO. */
  pauseMs?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

async function pagedIds(db: ReadDb, table: string, col: string, filter: (b: SelectBuilder) => SelectBuilder, o: Required<LoadOptions>): Promise<Set<string>> {
  const out = new Set<string>();
  let last = "";
  for (;;) {
    let q = filter(db.from(table).select(`id, ${col}`)).order("id", { ascending: true }).limit(o.pageSize);
    if (last) q = q.gt("id", last);
    const { data, error } = await q;
    if (error) throw new Error(`read ${table} failed`);
    const rows = data ?? [];
    for (const r of rows) if (typeof r[col] === "string") out.add(r[col] as string);
    if (rows.length < o.pageSize) break;
    last = String(rows[rows.length - 1].id);
    await o.sleep(o.pauseMs);
  }
  return out;
}

/** Demand and history signals (small tables). */
export async function loadSignals(db: ReadDb, opts: LoadOptions = {}): Promise<DemandSignals> {
  const o = withDefaults(opts);
  const collected = await pagedIds(db, "user_pins", "pin_id", b => b, o);
  const liveUs = await pagedIds(db, "market_listings", "pin_id", b => b.eq("source_id", "ebay_browse:ebay_us_active").eq("accepted", true), o);
  const liveUk = await pagedIds(db, "market_listings", "pin_id", b => b.eq("source_id", "ebay_browse:ebay_gb_active").eq("accepted", true), o);
  const sellerStock = await pagedIds(db, "pin_images", "pin_id", b => b.eq("source", "pinhunt_bulk_upload"), o);
  const searched = await pagedIds(db, "market_price_requests", "pin_id", b => b, o);
  o.log(`signals: collected ${collected.size}, live US ${liveUs.size}, live UK ${liveUk.size}, seller stock ${sellerStock.size}, searched ${searched.size}`);
  return { collected, liveUs, liveUk, sellerStock, searched };
}

/** Verified catalogue, light columns only, keyset-paged on pinhunt_id. */
export async function loadCandidates(db: ReadDb, opts: LoadOptions = {}): Promise<LightPin[]> {
  const o = withDefaults(opts);
  const out: LightPin[] = [];
  let last = "";
  for (;;) {
    let q = db.from("pins")
      .select("id, pinhunt_id, title, collection, origin, edition_type, limited_edition_size, release_year")
      .eq("verification_status", "verified")
      .order("pinhunt_id", { ascending: true })
      .limit(o.pageSize);
    if (last) q = q.gt("pinhunt_id", last);
    const { data, error } = await q;
    if (error) throw new Error("read pins failed");
    const rows = data ?? [];
    for (const r of rows) {
      out.push({
        uuid: String(r.id), pinhuntId: String(r.pinhunt_id), title: String(r.title ?? ""), collection: String(r.collection ?? ""),
        origin: String(r.origin ?? ""), edition: String(r.edition_type ?? ""),
        le: typeof r.limited_edition_size === "number" ? r.limited_edition_size : null,
        year: typeof r.release_year === "number" ? r.release_year : null,
      });
    }
    if (rows.length < o.pageSize) break;
    last = String(rows[rows.length - 1].pinhunt_id);
    if (out.length % 10_000 < o.pageSize) o.log(`pins read: ${out.length}`);
    await o.sleep(o.pauseMs);
  }
  return out;
}

function withDefaults(o: LoadOptions): Required<LoadOptions> {
  return {
    pageSize: o.pageSize ?? 1000,
    pauseMs: o.pauseMs ?? 150,
    sleep: o.sleep ?? (ms => new Promise(r => setTimeout(r, ms))),
    log: o.log ?? (() => {}),
  };
}

/** pin_images.source for Pin & Pop reference pictures (reference only, never shown to collectors). */
export const PINANDPOP_REFERENCE_SOURCE = "pin_and_pop";

/**
 * pins.id → Pin & Pop reference image URL for the given pins (select only,
 * 100 ids per read). For the maintainer's private validation page only.
 */
export async function loadReferenceImages(db: ReadDb, uuids: readonly string[]): Promise<Map<string, string>> {
  const ro = readOnlyDb(db as unknown as object) as unknown as ReadDb;
  const out = new Map<string, string>();
  const ids = [...new Set(uuids.filter(Boolean))];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await ro.from("pin_images")
      .select("pin_id, image_url")
      .eq("source", PINANDPOP_REFERENCE_SOURCE)
      .eq("image_type", "reference")
      .in("pin_id", ids.slice(i, i + 100));
    if (error) throw new Error("read pin_images failed");
    for (const r of data ?? []) {
      const url = typeof r.image_url === "string" ? r.image_url : "";
      if (url.startsWith("https://") && !out.has(String(r.pin_id))) out.set(String(r.pin_id), url);
    }
  }
  return out;
}

/** Full sample: candidates + signals → draw → full catalogue records (production mapping, rowToPin). */
export async function buildSample(
  db: ReadDb,
  opts: LoadOptions & { seed: string; source: string; now?: number; allocation?: readonly StratumSpec[] },
): Promise<{ sample: SampleFile; shortfalls: Array<{ stratum: string; wanted: number; got: number }> }> {
  const ro = readOnlyDb(db as unknown as object) as unknown as ReadDb;
  const signals = await loadSignals(ro, opts);
  const candidates = await loadCandidates(ro, opts);
  const { drawn, shortfalls } = drawSample(candidates, signals, opts.seed, opts.allocation);
  const repo = createSupabasePinRepository(ro as never);
  const full = new Map((await repo.getPinsByIds(drawn.map(d => d.light.pinhuntId))).map(p => [p.id, p]));
  const refs = await loadReferenceImages(ro, drawn.map(d => d.light.uuid));
  const pins: SamplePin[] = drawn
    .filter(d => full.has(d.light.pinhuntId))
    .map(d => ({
      pinhuntId: d.light.pinhuntId, uuid: d.light.uuid, market: d.market, stratum: d.stratum, tags: d.tags,
      searchedBefore: d.searchedBefore, pin: full.get(d.light.pinhuntId)!,
      ...(refs.has(d.light.uuid) ? { referenceImageUrl: refs.get(d.light.uuid)! } : {}),
    }));
  return {
    sample: { version: 1, seed: opts.seed, createdAt: new Date(opts.now ?? Date.now()).toISOString(), source: opts.source, pins },
    shortfalls,
  };
}
