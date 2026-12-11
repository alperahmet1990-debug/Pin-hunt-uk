/**
 * Re-match stored listings after a matcher change (#851). Reads every
 * accepted market_listings row (or those of the given pins), runs today's
 * matchListing v2 on its title against the pin record, and lists the rows it
 * now rejects, with each affected pin's Fair value before and after.
 *
 * With apply: marks those rows accepted = false with the new rejection reason
 * and recalculates the pin's valuations from the rows left
 * (revaluePinFromStoredEvidence). Never accepts a row that was rejected, and
 * makes no provider calls. Called only from scripts/market-rematch.mjs.
 *
 * Output never includes listing titles, links or seller data: counts,
 * reasons, pin ids and values only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { matchListing, type RejectionReason } from "../matching";
import { computePinValuations, type MarketValuationV2 } from "../valuation-v2";
import { loadStoredEvidence, revaluePinFromStoredEvidence, valuationV2Enabled } from "../valuation-v2-service";
import { refreshSource, rowContext } from "./sources";
import { SupabaseRefreshStore } from "./store";
import type { PinRef } from "./types";

const PAGE = 1000;
const IN_CHUNK = 100;
const PINHUNT_ID_RE = /^PHUK-[A-Z0-9]{4,12}$/;

export class RematchUsageError extends Error {}

export interface RematchOptions {
  pinhuntIds: string[];
  apply: boolean;
  production?: string;
}

export function parseRematchArgs(argv: string[], readFile: (p: string) => string): RematchOptions {
  const opts: RematchOptions = { pinhuntIds: [], apply: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new RematchUsageError(`${a} needs a value`);
      return v;
    };
    if (a === "--apply") opts.apply = true;
    else if (a === "--production") opts.production = value();
    else if (a === "--pinhunt-ids") opts.pinhuntIds.push(...value().split(","));
    else if (a === "--ids-file") opts.pinhuntIds.push(...readFile(value()).split(/[\s,]+/));
    else throw new RematchUsageError(`Unknown flag ${a}`);
  }
  opts.pinhuntIds = [...new Set(opts.pinhuntIds.map(s => s.trim()).filter(Boolean))];
  const bad = opts.pinhuntIds.find(id => !PINHUNT_ID_RE.test(id));
  if (bad) throw new RematchUsageError(`Not a PinHunt id: ${bad.slice(0, 40)}`);
  return opts;
}

export interface StoredListing {
  sourceId: string;
  externalId: string;
  pinUuid: string;
  title: string;
}

export interface RematchChange extends StoredListing {
  reason: RejectionReason | "unknown";
  score: number;
}

/** The listing language of a source ("en" when the source is unknown). */
export function sourceLang(sourceId: string): "en" | "fr" {
  const spec = refreshSource(sourceId);
  if (spec) return rowContext(spec, 0).lang === "fr" ? "fr" : "en";
  return /_fr_/.test(sourceId) ? "fr" : "en";
}

/** Pure part: which stored accepted rows today's matcher rejects. */
export function findRejections(rows: readonly StoredListing[], pins: ReadonlyMap<string, PinRef>): RematchChange[] {
  const out: RematchChange[] = [];
  for (const row of rows) {
    const ref = pins.get(row.pinUuid);
    if (!ref) continue;
    const m = matchListing(ref.pin, row.title, { mode: "v2", lang: sourceLang(row.sourceId) });
    if (!m.accepted) out.push({ ...row, reason: m.rejectionReason ?? "unknown", score: m.score });
  }
  return out;
}

async function loadAccepted(db: SupabaseClient, pinUuids: string[] | null): Promise<StoredListing[]> {
  const out: StoredListing[] = [];
  const parts = pinUuids === null ? [null] : chunk(pinUuids, IN_CHUNK);
  for (const part of parts) {
    for (let from = 0; ; from += PAGE) {
      let q = db.from("market_listings").select("source_id, external_id, pin_id, title").eq("accepted", true);
      if (part) q = q.in("pin_id", part);
      const { data, error } = await q.order("id").range(from, from + PAGE - 1);
      if (error) throw new Error("load listings");
      for (const r of (data ?? []) as Record<string, unknown>[]) {
        out.push({ sourceId: String(r.source_id), externalId: String(r.external_id), pinUuid: String(r.pin_id), title: String(r.title) });
      }
      if (!data || data.length < PAGE) break;
    }
  }
  return out;
}

async function pinhuntIdsFor(db: SupabaseClient, uuids: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const part of chunk(uuids, IN_CHUNK)) {
    const { data, error } = await db.from("pins").select("pinhunt_id").in("id", part);
    if (error) throw new Error("load pin ids");
    for (const r of (data ?? []) as Record<string, unknown>[]) if (typeof r.pinhunt_id === "string") out.push(r.pinhunt_id);
  }
  return out;
}

function fairText(vs: readonly MarketValuationV2[]): string {
  const shown = vs.filter(v => v.fair !== null).map(v => `${v.market} ${v.fair!.toFixed(2)} ${v.currency} (${v.confidence.band}, ${v.soldCount + v.activeCount})`);
  return shown.length ? shown.join("; ") : "no value";
}

export interface RematchDeps {
  db: SupabaseClient;
  env: NodeJS.ProcessEnv;
  print: (line: string) => void;
  now?: () => number;
}

export async function executeRematchCli(opts: RematchOptions, d: RematchDeps): Promise<number> {
  const { db, print } = d;
  const now = d.now?.() ?? Date.now();
  const store = new SupabaseRefreshStore(db, d.env);

  let scopeUuids: string[] | null = null;
  if (opts.pinhuntIds.length > 0) {
    const refs = await store.loadPins(opts.pinhuntIds);
    scopeUuids = refs.map(r => r.uuid);
    if (scopeUuids.length === 0) {
      print("None of the given pins were found.");
      return 1;
    }
  }
  const rows = await loadAccepted(db, scopeUuids);
  const uuids = [...new Set(rows.map(r => r.pinUuid))];
  const refs = await store.loadPins(await pinhuntIdsFor(db, uuids));
  const pins = new Map(refs.map(r => [r.uuid, r]));
  const changes = findRejections(rows, pins);

  print(`${opts.apply ? "APPLY" : "DRY RUN"}: ${rows.length} accepted listing(s) on ${uuids.length} pin(s); today's matcher rejects ${changes.length}.`);
  const byReason = new Map<string, number>();
  for (const c of changes) byReason.set(c.reason, (byReason.get(c.reason) ?? 0) + 1);
  for (const [reason, n] of [...byReason].sort((a, b) => b[1] - a[1])) print(`  ${reason}: ${n}`);

  const affected = [...new Set(changes.map(c => c.pinUuid))];
  const rejectedKeys = new Set(changes.map(c => `${c.pinUuid}|${c.sourceId}|${c.externalId}`));
  print("");
  print(`Pins whose value changes (${affected.length}):`);
  for (const uuid of affected) {
    const ref = pins.get(uuid)!;
    const evidence = await loadStoredEvidence(db, uuid, now, d.env);
    const kept = evidence.filter(e => !rejectedKeys.has(`${uuid}|${e.sourceId}|${e.externalId}`));
    const before = computePinValuations(evidence, { now, env: d.env });
    const after = computePinValuations(kept, { now, env: d.env });
    const n = changes.filter(c => c.pinUuid === uuid).length;
    print(`  ${ref.pinhuntId} ${ref.pin.title.slice(0, 50)}: -${n} listing(s) | before ${fairText(before)} | after ${fairText(after)}`);
  }

  if (!opts.apply) {
    print("");
    print("Dry run: nothing written. Add --apply to mark these listings rejected and recalculate the values above.");
    return 0;
  }
  if (!valuationV2Enabled(d.env)) {
    print("MARKET_VALUATION_V2_ENABLED=true is needed with --apply (values are recalculated after the update).");
    return 1;
  }
  let updated = 0;
  for (const c of changes) {
    const reason = /^[a-z_]{2,40}$/.test(c.reason) ? c.reason : "unknown";
    const { error } = await db
      .from("market_listings")
      .update({ accepted: false, rejection_reason: reason, match_score: Math.max(-9999, Math.min(9999, Math.round(c.score * 100) / 100)) })
      .eq("source_id", c.sourceId)
      .eq("external_id", c.externalId)
      .eq("pin_id", c.pinUuid)
      .eq("accepted", true);
    if (error) throw new Error("update listing");
    updated += 1;
  }
  for (const uuid of affected) await revaluePinFromStoredEvidence(db, uuid, { now, env: d.env });
  print("");
  print(`Marked ${updated} listing(s) rejected and recalculated ${affected.length} pin(s).`);
  return 0;
}

function chunk<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}
