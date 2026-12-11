/**
 * Active-listing experiment through Soldgraph (`--provider soldgraph`, the
 * default; `--provider ebay_browse` keeps the free Browse version, active.ts).
 *
 * Scenarios (one Soldgraph request = 1 credit; every fallback assumed to run):
 *   E1  eBay active (GET /v1/ebay/listings, buy it now, domestic sellers,
 *       count 200), title query, in the pin's sample market + UK for every
 *       pin + FR for Paris pins                                  (= Browse L3)
 *   E2  same, enriched query + title fallback when it finds nothing (= L4)
 *   V1  Vinted UK (GET /v1/vinted/listings, one page), title query, every pin
 *   V2  Vinted FR, French title query, Paris pins only
 *   U1  OPTIONAL (--uk-sold, off by default): eBay UK SOLD, title query,
 *       count 200, for the US-market pins (a UK sold truth to compare with)
 * Vinted queries have minus-words stripped, as the adapter sends them.
 *
 * It reuses #1131's machinery unchanged in spirit: the crash-safe credit
 * ledger (ledger.ts), the run gate (runGateRefusals: usage.json < 1 hour,
 * --approved-by, --max-credits ≥ ledger + worst case, idempotency keys) with
 * its own ceiling, and the runner (runner.ts) with a route per call. For
 * analysis the Soldgraph rows are mapped onto the Browse experiment's items
 * so active-analyse.ts (estimators, sold truth from #1131, the validation
 * page and its judgements by item id) applies as is. Pure: no I/O.
 */
import { createHash } from "node:crypto";
import { normaliseQueryKey } from "../adapter";
import { EBAY_ACTIVE_PARAMS, SOLDGRAPH_EBAY_ACTIVE_ROUTE } from "../adapters/soldgraph-ebay-active";
import { SOLDGRAPH_VINTED_ROUTE, stripMinusWords } from "../adapters/soldgraph-vinted-active";
import { SOLDGRAPH_EBAY_SOLD_ROUTE } from "../adapters/soldgraph-ebay-sold";
import { parseBool, parseCount, parseMoney, pick } from "../adapters/normalise";
import { parseItemCountry } from "../region";
import { buildEnglishQueries } from "../queries";
import { isParis } from "./sample";
import {
  EXPECTED_FALLBACK_RATE,
  type ExperimentCountry,
  type ExperimentPlan,
  type PinScenarioPlan,
  type PlannedCall,
  type SamplePin,
  type Scenario,
} from "./core";
import { searchParams, type CallResult } from "./runner";
import { planActive, type ActiveItem, type ActiveMarket, type ActivePlan, type ActivePlannedCall } from "./active";
import type { ActiveCallResult } from "./active-run";

export const SG_ACTIVE_SCENARIOS = ["E1", "E2", "V1", "V2", "U1"] as const;
export type SgActiveScenario = (typeof SG_ACTIVE_SCENARIOS)[number];
export type SgChannel = "ebay" | "vinted" | "sold";

export const SG_ACTIVE_SCENARIO_DEFS: Readonly<Record<SgActiveScenario, { channel: SgChannel; label: string; optional?: boolean }>> = {
  E1: { channel: "ebay", label: "eBay active, title query, 200 rows (sample market + UK; FR for Paris pins)" },
  E2: { channel: "ebay", label: "eBay active, enriched query + title fallback, 200 rows (same markets)" },
  V1: { channel: "vinted", label: "Vinted UK, title query, one page (every pin)" },
  V2: { channel: "vinted", label: "Vinted FR, French title query, one page (Paris pins)" },
  U1: { channel: "sold", label: "OPTIONAL eBay UK sold, title query, 200 rows (US-market pins)", optional: true },
};

/** The most credits a Soldgraph active run may be approved for (cumulative on one --out ledger). */
export const SG_ACTIVE_CREDIT_CEILING = 2500;

const COUNTRY: Record<ActiveMarket, ExperimentCountry> = { UK: "uk", US: "us", FR: "fr" };
const MARKET: Record<ExperimentCountry, ActiveMarket> = { uk: "UK", us: "US", fr: "FR" };

export const sgCallKey = (route: string, country: string, q: string) => `${route}|${country}|${normaliseQueryKey(q)}`;

const parisPin = (p: SamplePin) => isParis({ origin: p.pin.origin ?? "" }) || p.tags.some(t => /paris/.test(t));

export interface SgActivePlanOptions {
  seed: string;
  scenarios?: readonly SgActiveScenario[];
  /** Include U1 (default false). */
  ukSold?: boolean;
}

/** Browse-shaped plans per channel, for planning and for the analysis. */
export function sgChannelPlans(pins: readonly SamplePin[], opts: SgActivePlanOptions): { ebay: ActivePlan | null; vintedUk: ActivePlan | null; vintedFr: ActivePlan | null } {
  const want = new Set(opts.scenarios ?? SG_ACTIVE_SCENARIOS.filter(s => s !== "U1"));
  const ebayScenarios = [...(want.has("E1") ? ["L3" as const] : []), ...(want.has("E2") ? ["L4" as const] : [])];
  return {
    ebay: ebayScenarios.length ? planActive(pins, { seed: opts.seed, scenarios: ebayScenarios }) : null,
    vintedUk: want.has("V1")
      ? planActive(pins, { seed: opts.seed, scenarios: ["L3"], markets: () => ["UK"], query: stripMinusWords, marketplace: () => "VINTED_GB" })
      : null,
    vintedFr: want.has("V2")
      ? planActive(pins.filter(parisPin), { seed: opts.seed, scenarios: ["L3"], markets: () => ["FR"], query: stripMinusWords, marketplace: () => "VINTED_FR" })
      : null,
  };
}

export interface SgScenarioCredits {
  scenario: SgActiveScenario;
  label: string;
  /** Unique requests this scenario sends on its own (every fallback run). */
  worstCase: number;
  unconditional: number;
  conditional: number;
  byMarket: Partial<Record<ActiveMarket, number>>;
}

export interface SgActivePlan extends ExperimentPlan {
  provider: "soldgraph";
  scenarios: SgActiveScenario[];
  ukSold: boolean;
  byScenario: SgScenarioCredits[];
}

/** Credits are calls: every planned call is one page (maxPages 1). */
export function planSoldgraphActive(pins: readonly SamplePin[], opts: SgActivePlanOptions): SgActivePlan {
  const ch = sgChannelPlans(pins, opts);
  const calls = new Map<string, PlannedCall>();
  const pinPlans: PinScenarioPlan[] = [];
  const byScenario = new Map<SgActiveScenario, { keys: Map<string, boolean>; byMarket: Partial<Record<ActiveMarket, Set<string>>> }>();
  let uses = 0;

  const note = (s: SgActiveScenario, key: string, conditional: boolean, market: ActiveMarket) => {
    const e = byScenario.get(s) ?? { keys: new Map<string, boolean>(), byMarket: {} as Partial<Record<ActiveMarket, Set<string>>> };
    // A key is conditional for a scenario only if every use there is a fallback.
    e.keys.set(key, (e.keys.get(key) ?? true) && conditional);
    (e.byMarket[market] ??= new Set()).add(key);
    byScenario.set(s, e);
  };
  const add = (key: string, base: Omit<PlannedCall, "key" | "scenarios" | "pinhuntIds" | "rank" | "conditional">, rank: 1 | 2, s: SgActiveScenario, ids: readonly string[]) => {
    uses += 1;
    const c = calls.get(key);
    const label = s as unknown as Scenario; // the runner treats scenarios as opaque labels
    if (!c) calls.set(key, { key, ...base, rank, conditional: rank === 2, scenarios: [label], pinhuntIds: [...ids] });
    else {
      if (rank === 1) {
        c.rank = 1;
        c.conditional = false;
      }
      if (!c.scenarios.includes(label)) c.scenarios.push(label);
      for (const id of ids) if (!c.pinhuntIds.includes(id)) c.pinhuntIds.push(id);
    }
  };

  const fromActive = (plan: ActivePlan | null, route: string, params: (c: ActivePlannedCall) => Record<string, string | number>, scenarioOf: (l: string) => SgActiveScenario) => {
    if (!plan) return;
    const keyOf = new Map<string, string>();
    for (const c of plan.calls) {
      const country = COUNTRY[c.market];
      const key = sgCallKey(route, country, c.q);
      keyOf.set(c.key, key);
      for (const l of c.scenarios) {
        const s = scenarioOf(l);
        add(key, { country, q: c.q, count: c.limit === 200 && route === SOLDGRAPH_EBAY_ACTIVE_ROUTE ? 200 : null, route, params: params(c) }, c.conditional ? 2 : 1, s, c.pinhuntIds);
      }
    }
    for (const pp of plan.pinPlans) {
      const s = scenarioOf(pp.scenario);
      const q1Key = pp.q1Key ? keyOf.get(pp.q1Key) ?? null : null;
      const fallbackKey = pp.fallbackKey ? keyOf.get(pp.fallbackKey) ?? null : null;
      if (q1Key) note(s, q1Key, false, pp.market);
      if (fallbackKey) note(s, fallbackKey, true, pp.market);
      pinPlans.push({ pinhuntId: pp.pinhuntId, scenario: s as unknown as Scenario, q1Key, fallbackKey, market: pp.market } as PinScenarioPlan);
    }
  };
  // Re-derive which pin plan a scenario call belongs to: planActive labels L3/L4.
  fromActive(ch.ebay, SOLDGRAPH_EBAY_ACTIVE_ROUTE, c => ({ ...EBAY_ACTIVE_PARAMS, q: c.q, country: COUNTRY[c.market] }), l => (l === "L3" ? "E1" : "E2"));
  fromActive(ch.vintedUk, SOLDGRAPH_VINTED_ROUTE, c => ({ q: c.q, country: "uk" }), () => "V1");
  fromActive(ch.vintedFr, SOLDGRAPH_VINTED_ROUTE, c => ({ q: c.q, country: "fr" }), () => "V2");

  const wantUkSold = opts.ukSold === true && (opts.scenarios ? opts.scenarios.includes("U1") : true);
  if (wantUkSold) {
    for (const p of pins.filter(x => x.market === "US")) {
      const q = buildEnglishQueries(p.pin, 1)[0] ?? null;
      if (!q) {
        pinPlans.push({ pinhuntId: p.pinhuntId, scenario: "U1" as unknown as Scenario, q1Key: null, fallbackKey: null, market: "UK" } as PinScenarioPlan);
        continue;
      }
      const key = sgCallKey(SOLDGRAPH_EBAY_SOLD_ROUTE, "uk", q);
      add(key, { country: "uk", q, count: 200, route: SOLDGRAPH_EBAY_SOLD_ROUTE, params: searchParams({ country: "uk", q, count: 200 }) }, 1, "U1", [p.pinhuntId]);
      note("U1", key, false, "UK");
      pinPlans.push({ pinhuntId: p.pinhuntId, scenario: "U1" as unknown as Scenario, q1Key: key, fallbackKey: null, market: "UK" } as PinScenarioPlan);
    }
  }

  const list = [...calls.values()];
  const conditional = list.filter(c => c.conditional).length;
  const unconditional = list.length - conditional;
  const scenarios = SG_ACTIVE_SCENARIOS.filter(s => byScenario.has(s) || (s !== "U1" && (opts.scenarios ?? SG_ACTIVE_SCENARIOS).includes(s)) || (s === "U1" && wantUkSold));
  return {
    provider: "soldgraph",
    mode: "full",
    seed: opts.seed,
    pins: pins.length,
    verifyPinIds: [],
    calls: list,
    pinPlans,
    scenarios,
    ukSold: wantUkSold,
    totals: {
      worstCase: list.length,
      unconditional,
      conditional,
      expected: Math.round(unconditional + EXPECTED_FALLBACK_RATE * conditional),
      standaloneWorstCase: { A: 0, B: 0, C: 0, D: 0 },
      shared: uses - list.length,
    },
    byScenario: scenarios.map(s => {
      const e = byScenario.get(s);
      const keys = e ? [...e.keys.values()] : [];
      return {
        scenario: s,
        label: SG_ACTIVE_SCENARIO_DEFS[s].label,
        worstCase: keys.length,
        unconditional: keys.filter(c => !c).length,
        conditional: keys.filter(c => c).length,
        byMarket: Object.fromEntries(Object.entries(e?.byMarket ?? {}).map(([m, set]) => [m, (set as Set<string>).size])),
      };
    }),
  };
}

export function formatSgActivePlan(plan: SgActivePlan, sampleSource: string, extra?: { withUkSold?: SgActivePlan | null }): string[] {
  const t = plan.totals;
  const lines = [
    `Active-listing experiment via Soldgraph: plan (${plan.pins} pins, sample: ${sampleSource}, seed "${plan.seed}")`,
    "Credits: 1 per request (one page each); fallbacks counted as if every one runs (worst case).",
    "",
    "Per scenario on its own (no sharing with other scenarios):",
    ...plan.byScenario.map(b => `  ${b.scenario}  ${String(b.worstCase).padStart(4)} credits (first ${b.unconditional}, fallbacks ${b.conditional}; ${Object.entries(b.byMarket).map(([m, n]) => `${m} ${n}`).join(", ")})  ${b.label}`),
    "",
    `Total, shared requests sent once: ${t.worstCase} credits worst case (first searches ${t.unconditional}, fallbacks ${t.conditional}; ${t.shared} shared), expected ≈ ${t.expected}.`,
  ];
  if (extra?.withUkSold) {
    const u = extra.withUkSold;
    const u1 = u.byScenario.find(b => b.scenario === "U1");
    lines.push(`With the optional UK sold scenario (--uk-sold): ${u.totals.worstCase} credits worst case (U1 adds ${u.totals.worstCase - t.worstCase}; on its own ${u1?.worstCase ?? 0}).`);
  }
  lines.push(
    "",
    "Approval gate (active-run --provider soldgraph refuses unless all hold):",
    `  --execute, --approved-by <name>, --max-credits N ≥ ledger + worst case still to send and ≤ ${SG_ACTIVE_CREDIT_CEILING},`,
    "  a usage.json in --out from `usage` less than 1 hour old showing enough requests left, SOLDGRAPH_API_KEY set,",
    "  --out a private folder outside the repository. Seller usernames are hashed with a per-folder salt; nothing is",
    "  written to any database.",
  );
  return lines;
}

// ─── Rows → Browse-shaped items (analysis) ───────────────────────────────────

const SELLER_FIELD = /seller|feedback|username|store_name/i;

/** Ledger sanitiser: seller fields dropped; the username kept only as a salted hash. */
export function sanitiseSgActiveRow(row: unknown, salt: string): Record<string, unknown> {
  if (typeof row !== "object" || row === null || Array.isArray(row)) return {};
  const r = row as Record<string, unknown>;
  const user = typeof r.seller_username === "string" && r.seller_username.trim() ? r.seller_username.trim().toLowerCase() : null;
  const out = Object.fromEntries(Object.entries(r).filter(([k]) => !SELLER_FIELD.test(k)));
  if (user) out.pinhunt_seller_hash = createHash("sha256").update(`${salt}|${user}`).digest("hex").slice(0, 16);
  return out;
}

const httpsUrl = (v: unknown) => (typeof v === "string" && /^https:\/\/[^\s"'<>]+$/i.test(v) && v.length <= 2000 ? v : null);
const text = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);

/** A sanitised Soldgraph eBay-active or Vinted row as the Browse experiment's item. */
export function sgRowToItem(row: Record<string, unknown>, channel: "ebay" | "vinted", country: ExperimentCountry): ActiveItem | null {
  const id = text(pick(row, "id", "item_id", "listing_id"), 200);
  const title = text(pick(row, "title", "name"), 300);
  if (!id || !title) return null;
  const lang = country === "fr" ? "fr" : "en";
  const priced = pick(row, "displayed_price", "price", "asking_price");
  const money = parseMoney(priced, lang);
  const ship = parseMoney(pick(row, "displayed_shipping", "shipping", "shipping_price"), lang);
  const format = String(pick(row, "format", "buying_format") ?? "").toLowerCase();
  const bids = parseCount(pick(row, "bid_count", "bids"));
  const bestOffer = parseBool(pick(row, "best_offer", "best_offer_enabled"));
  const buyingOptions = channel === "vinted"
    ? ["FIXED_PRICE", "BEST_OFFER"] // Vinted: every listing takes offers
    : format.includes("auction") ? ["AUCTION"] : bestOffer === true ? ["FIXED_PRICE", "BEST_OFFER"] : ["FIXED_PRICE"];
  const loc = channel === "ebay" ? parseItemCountry(pick(row, "location_text", "location")) : null;
  const condition = text(pick(row, "condition", "condition_text", "status_label"), 100);
  return {
    itemId: id,
    legacyId: channel === "ebay" && /^\d+$/.test(id) ? id : null,
    title,
    price: money.amount,
    currency: money.currency ?? (typeof row.currency === "string" ? row.currency : null),
    shipping: ship.amount,
    shippingCurrency: ship.currency,
    buyingOptions,
    condition,
    conditionId: null,
    country: loc,
    imageUrl: httpsUrl(pick(row, "image", "image_url")),
    url: httpsUrl(pick(row, "link", "url", "listing_url")),
    variation: priced === undefined && pick(row, "displayed_price_range") !== undefined,
    bidCount: bids,
    sellerKey: typeof row.pinhunt_seller_hash === "string" ? row.pinhunt_seller_hash : null,
  };
}

/**
 * The run's results as the Browse analysis expects them, for one channel
 * plan from sgChannelPlans (keys rewritten back to that plan's call keys).
 */
export function sgResultsForChannel(plan: ActivePlan, channel: "ebay" | "vinted", results: ReadonlyMap<string, CallResult>): Map<string, ActiveCallResult> {
  const route = channel === "ebay" ? SOLDGRAPH_EBAY_ACTIVE_ROUTE : SOLDGRAPH_VINTED_ROUTE;
  const out = new Map<string, ActiveCallResult>();
  for (const c of plan.calls) {
    const country = COUNTRY[c.market];
    const r = results.get(sgCallKey(route, country, c.q));
    if (!r) continue;
    const items = r.ok ? r.rows.map(row => sgRowToItem(row, channel, country)).filter((x): x is ActiveItem => x !== null) : [];
    out.set(c.key, { key: c.key, startedAt: r.startedAt, latencyMs: r.latencyMs, ok: r.ok, ...(r.error ? { error: r.error } : {}), items, rowCount: r.rowCount, total: null });
  }
  return out;
}

export const marketOfCountry = (c: ExperimentCountry): ActiveMarket => MARKET[c];
