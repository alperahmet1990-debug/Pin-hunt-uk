/**
 * eBay asking-price range per market (LW-P03, #912).
 *
 * The pin page's fallback when there's no sold price: the range of current
 * eBay asking prices, kept apart per market and always labelled as asking
 * prices. It is never a value: nothing here mixes in sold evidence, and
 * nothing converts currencies.
 *
 * Reads stored rows only (market_listings from our own eBay Browse refresh,
 * migration 098); it never calls a provider. A listing counts when it is:
 *   - from ebay_browse:ebay_gb_active (UK, GBP) or ebay_browse:ebay_us_active (US, USD);
 *   - an accepted match for the pin, price_kind 'active', with a price in the
 *     source's own currency (any other currency is left out, not converted);
 *   - current: not past expires_at, and not seen to have ended (end_state
 *     null or 'active', no ended_at).
 * A market needs MIN_ASKING_LISTINGS (4) such listings, else it's left out.
 * Item price only: shipping isn't added (it's often unknown).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const MIN_ASKING_LISTINGS = 4;

export const ASKING_SOURCES = [
  { sourceId: "ebay_browse:ebay_gb_active", market: "UK", currency: "GBP" },
  { sourceId: "ebay_browse:ebay_us_active", market: "US", currency: "USD" },
] as const;

export interface AskingRange {
  kind: "asking";
  market: "UK" | "US";
  currency: "GBP" | "USD";
  sourceId: string;
  low: number;
  median: number;
  high: number;
  count: number;
  /** Newest last_seen_at among the counted listings (YYYY-MM-DD). */
  latestSeenDate: string | null;
}

export interface AskingRow {
  source_id: string;
  price: number | string | null;
  currency: string;
  price_kind: string;
  accepted: boolean;
  expires_at: string;
  last_seen_at: string | null;
  end_state?: string | null;
  ended_at?: string | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Whether a stored row is a current, usable asking price for its source. */
export function isCurrentAsking(row: AskingRow, now: number): boolean {
  const source = ASKING_SOURCES.find((s) => s.sourceId === row.source_id);
  if (!source) return false;
  if (row.price_kind !== "active" || row.accepted !== true) return false;
  if (row.currency !== source.currency) return false;
  const price = Number(row.price);
  if (row.price === null || row.price === "" || !Number.isFinite(price) || price <= 0) return false;
  const expires = Date.parse(row.expires_at);
  if (!Number.isFinite(expires) || expires <= now) return false;
  if (row.ended_at) return false;
  if (row.end_state && row.end_state !== "active") return false;
  return true;
}

/** Ranges per market from stored rows. Pure; markets with too few listings are left out. */
export function summariseAsking(rows: readonly AskingRow[], now: number): AskingRange[] {
  const out: AskingRange[] = [];
  for (const source of ASKING_SOURCES) {
    const current = rows.filter((r) => r.source_id === source.sourceId && isCurrentAsking(r, now));
    if (current.length < MIN_ASKING_LISTINGS) continue;
    const prices = current.map((r) => Number(r.price)).sort((a, b) => a - b);
    const seen = current.map((r) => r.last_seen_at ?? "").filter((d) => /^\d{4}-\d{2}-\d{2}/.test(d)).sort();
    out.push({
      kind: "asking",
      market: source.market,
      currency: source.currency,
      sourceId: source.sourceId,
      low: round2(prices[0]),
      median: round2(median(prices)),
      high: round2(prices[prices.length - 1]),
      count: prices.length,
      latestSeenDate: seen.length ? seen[seen.length - 1].slice(0, 10) : null,
    });
  }
  return out;
}

/** Most rows read for one pin (one market rarely has more than a few dozen). */
const READ_CAP = 500;

/** Read one pin's current eBay asking rows (service role) and summarise them. */
export async function askingRangesForPin(db: SupabaseClient, pinUuid: string, now = Date.now()): Promise<AskingRange[]> {
  const { data, error } = await db
    .from("market_listings")
    .select("source_id, price, currency, price_kind, accepted, expires_at, last_seen_at, end_state, ended_at")
    .eq("pin_id", pinUuid)
    .in("source_id", ASKING_SOURCES.map((s) => s.sourceId))
    .eq("price_kind", "active")
    .eq("accepted", true)
    .gt("expires_at", new Date(now).toISOString())
    .is("ended_at", null)
    .order("last_seen_at", { ascending: false })
    .limit(READ_CAP);
  if (error) throw new Error(error.message);
  return summariseAsking((data ?? []) as AskingRow[], now);
}
