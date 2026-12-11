/**
 * Read-only loader for the demand-led asking refresh (demand.ts): builds the
 * planner's DemandCandidate list from existing tables. Selects only; nothing
 * is written, and no provider is called.
 *
 *   user_pins              owned / wanted (ISO) / for_trade per pin, one per
 *                          collector and status, decayed by updated_at
 *   market_price_requests  collector "Get a price" requests (origin 'user')
 *                          in the last 180 days, decayed by created_at
 *   pins                   pinhunt_id, origin (DLP / UK parks), release_year
 *   market_valuations      the current sold band per pin and market (the
 *                          planner skips medium/high: asking is a fallback)
 *   market_listings        stored active rows of the asking sources: the
 *                          last asking refresh per source, and live UK / US
 *                          counts (accepted rows)
 *
 * Not loaded (no table records them yet): scans per pin, pin views and UK
 * seller stock; they count as 0 / false.
 *
 * Every read is paged or chunked and capped (DEMAND_LOAD_CAPS); a cap that
 * is reached is reported in `truncated` so the plan says it is partial.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MarketCode } from "@workspace/pin-repository";
import { askingSourceInfo } from "../asking-config";
import { NO_SIGNALS, decayedCount, type DemandCandidate, type DemandSignals } from "./demand";

export const DEMAND_LOAD_CAPS = { userPins: 20_000, priceRequests: 5_000, pins: 5_000, listings: 20_000 } as const;
const PAGE = 1000;
const CHUNK = 200;
const DAY_MS = 86_400_000;
const PRICE_REQUEST_DAYS = 180;
const DLP_OR_UK = /paris|\bdlp\b|disneyland resort paris|\buk\b|united kingdom|london|disney store uk/i;

export interface DemandLoad {
  candidates: DemandCandidate[];
  /** Pins with at least one loaded signal. */
  pinsWithSignals: number;
  /** Reads that hit their cap (the plan may be partial). */
  truncated: string[];
  /** Signals the planner weighs that no table records yet. */
  notLoaded: string[];
}

type Row = Record<string, unknown>;

async function paged(make: (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: { message: string } | null }>, cap: number): Promise<{ rows: Row[]; truncated: boolean }> {
  const rows: Row[] = [];
  for (let from = 0; from < cap; from += PAGE) {
    const to = Math.min(from + PAGE, cap) - 1;
    const { data, error } = await make(from, to);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < to - from + 1) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

async function chunked(ids: readonly string[], read: (chunk: string[]) => PromiseLike<{ data: Row[] | null; error: { message: string } | null }>): Promise<Row[]> {
  const out: Row[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await read(ids.slice(i, i + CHUNK));
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
  }
  return out;
}

const str = (v: unknown) => (typeof v === "string" ? v : null);

/** Load candidates for the asking sources' markets. Read-only. */
export async function loadDemandCandidates(
  db: SupabaseClient,
  opts: { now: number; sources: readonly string[]; caps?: Partial<Record<keyof typeof DEMAND_LOAD_CAPS, number>> },
): Promise<DemandLoad> {
  const caps = { ...DEMAND_LOAD_CAPS, ...opts.caps };
  const infos = opts.sources.map(id => askingSourceInfo(id)).filter((s): s is NonNullable<typeof s> => s !== undefined);
  const markets = [...new Set(infos.map(s => s.market))] as MarketCode[];
  const truncated: string[] = [];
  const notLoaded = ["scans", "views", "ukSellerStock"];
  if (!markets.length) return { candidates: [], pinsWithSignals: 0, truncated, notLoaded };

  // 1. Collection statuses (one per collector, pin and status).
  const up = await paged((a, b) => db.from("user_pins").select("pin_id, user_id, status, updated_at").in("status", ["owned", "wanted", "for_trade"]).order("id").range(a, b), caps.userPins);
  if (up.truncated) truncated.push(`user_pins (first ${caps.userPins} rows)`);
  const events = new Map<string, { owned: Map<string, string>; wanted: Map<string, string>; for_trade: Map<string, string>; requests: string[] }>();
  const ev = (pin: string) => {
    let e = events.get(pin);
    if (!e) events.set(pin, (e = { owned: new Map(), wanted: new Map(), for_trade: new Map(), requests: [] }));
    return e;
  };
  for (const r of up.rows) {
    const pin = str(r.pin_id);
    const status = str(r.status);
    if (!pin || (status !== "owned" && status !== "wanted" && status !== "for_trade")) continue;
    ev(pin)[status].set(str(r.user_id) ?? `row${ev(pin)[status].size}`, str(r.updated_at) ?? new Date(opts.now).toISOString());
  }

  // 2. Collector price requests.
  const since = new Date(opts.now - PRICE_REQUEST_DAYS * DAY_MS).toISOString();
  const pr = await paged((a, b) => db.from("market_price_requests").select("pin_id, created_at").eq("origin", "user").gte("created_at", since).order("created_at", { ascending: false }).range(a, b), caps.priceRequests);
  if (pr.truncated) truncated.push(`market_price_requests (latest ${caps.priceRequests})`);
  for (const r of pr.rows) {
    const pin = str(r.pin_id);
    const at = str(r.created_at);
    if (pin && at) ev(pin).requests.push(at);
  }

  let pinUuids = [...events.keys()].sort();
  if (pinUuids.length > caps.pins) {
    truncated.push(`pins (first ${caps.pins} of ${pinUuids.length} with signals)`);
    pinUuids = pinUuids.slice(0, caps.pins);
  }

  // 3. Pin facts, 4. sold bands, 5. stored asking rows.
  const pins = await chunked(pinUuids, c => db.from("pins").select("id, pinhunt_id, origin, release_year").in("id", c));
  const vals = await chunked(pinUuids, c => db.from("market_valuations").select("pin_id, market, confidence_band").in("pin_id", c).in("market", markets));
  const sourceIds = infos.map(s => s.sourceId);
  const liveIds = ["ebay_browse:ebay_gb_active", "ebay_browse:ebay_us_active", "soldgraph:ebay_gb_active", "soldgraph:ebay_us_active", "soldgraph:vinted_gb_active"];
  const listingSources = [...new Set([...sourceIds, ...liveIds])];
  let listingRows = 0;
  const listings = await chunked(pinUuids, async c => {
    if (listingRows >= caps.listings) return { data: [], error: null };
    const r = await db.from("market_listings").select("pin_id, source_id, last_seen_at, accepted")
      .in("pin_id", c).in("source_id", listingSources).eq("price_kind", "active")
      .order("last_seen_at", { ascending: false }).limit(Math.min(CHUNK * 50, caps.listings - listingRows));
    listingRows += r.data?.length ?? 0;
    return r;
  });
  if (listingRows >= caps.listings) truncated.push(`market_listings (first ${caps.listings} rows)`);

  const band = new Map(vals.map(v => [`${str(v.pin_id)}|${str(v.market)}`, str(v.confidence_band)]));
  const last = new Map<string, Record<string, string>>();
  const live = new Map<string, { UK: number; US: number }>();
  for (const l of listings) {
    const pin = str(l.pin_id);
    const src = str(l.source_id);
    const seen = str(l.last_seen_at);
    if (!pin || !src) continue;
    const per = last.get(pin) ?? {};
    if (seen && (!per[src] || seen > per[src])) per[src] = seen;
    last.set(pin, per);
    const m = askingSourceInfo(src)?.market;
    if (l.accepted === true && (m === "UK" || m === "US")) {
      const c = live.get(pin) ?? { UK: 0, US: 0 };
      c[m] += 1;
      live.set(pin, c);
    }
  }

  const year = new Date(opts.now).getUTCFullYear();
  const candidates: DemandCandidate[] = [];
  for (const p of pins) {
    const uuid = str(p.id);
    const pinhuntId = str(p.pinhunt_id);
    const e = uuid ? events.get(uuid) : undefined;
    if (!uuid || !pinhuntId || !e) continue;
    const signals: DemandSignals = {
      ...NO_SIGNALS,
      priceRequests: decayedCount(e.requests, opts.now),
      iso: decayedCount([...e.wanted.values()], opts.now),
      forTrade: decayedCount([...e.for_trade.values()], opts.now),
      owned: decayedCount([...e.owned.values()], opts.now),
      liveUk: live.get(uuid)?.UK ?? 0,
      liveUs: live.get(uuid)?.US ?? 0,
      recent: typeof p.release_year === "number" && p.release_year >= year - 1,
      dlpOrUkOrigin: DLP_OR_UK.test(str(p.origin) ?? ""),
    };
    for (const market of markets) {
      const b = band.get(`${uuid}|${market}`);
      candidates.push({
        pinId: pinhuntId,
        market,
        signals,
        soldBand: b === "high" || b === "medium" || b === "low" || b === "insufficient" ? b : null,
        lastAskingRefresh: last.get(uuid) ?? {},
      });
    }
  }
  return { candidates, pinsWithSignals: pins.length, truncated, notLoaded };
}
