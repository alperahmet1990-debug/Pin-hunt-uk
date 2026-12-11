/**
 * One validation page for both experiments: the Soldgraph sold sheet
 * (validation.csv) and the active-listing sheet (active-validation.csv).
 *
 * combineValidation: ids prefixed `sold:` / `active:`, a `listing_kind`
 * column, judgements already made in either experiment carried over, and the
 * same listing for the same pin shown once.
 * splitValidation: the exported combined sheet back into each experiment's
 * results file with the original ids, so `analyse` and `active-analyse` read
 * it unchanged. A non-empty judgement or note is never replaced by an empty one.
 */
import { VALIDATION_COLUMNS } from "./analyse";
import type { ValidationRecord } from "./validation-page";

export type ListingKind = "sold" | "active";
export const MIXED_COLUMNS = [...VALIDATION_COLUMNS, "listing_kind"] as const;
export type MixedRecord = Record<(typeof MIXED_COLUMNS)[number], string>;

/** CSV rows (header first) → records keyed by column; missing columns are "". */
function rowsToRecords<C extends string>(rows: readonly (readonly string[])[], cols: readonly C[]): Record<C, string>[] {
  const head = rows[0] ?? [];
  return rows
    .slice(1)
    .filter(r => r.some(v => v !== ""))
    .map(r => Object.fromEntries(cols.map(c => [c, head.indexOf(c) >= 0 ? (r[head.indexOf(c)] ?? "") : ""])) as Record<C, string>);
}

const dedupeKey = (r: { listing_url: string; pinhunt_id: string }) => `${r.pinhunt_id}\n${r.listing_url}`;
const prefix = (kind: ListingKind, id: string) => `${kind}:${id}`;

export interface CombineInput {
  /** validation.csv rows (header first). */
  sold: readonly (readonly string[])[];
  /** active-validation.csv rows (header first). */
  active: readonly (readonly string[])[];
  /** Earlier judgements: validation-results.csv / active-validation-results.csv rows, if any. */
  soldResults?: readonly (readonly string[])[];
  activeResults?: readonly (readonly string[])[];
}

export interface CombineStats {
  sold: number;
  active: number;
  accepted: { sold: number; active: number };
  rejected: { sold: number; active: number };
  carried: number;
  deduplicated: number;
  missingPinImage: number;
  missingListingImage: number;
  missingEither: number;
}

export function combineValidation(input: CombineInput): { records: MixedRecord[]; stats: CombineStats } {
  const earlier = (rows?: readonly (readonly string[])[]) =>
    new Map(rowsToRecords(rows ?? [], VALIDATION_COLUMNS).map(r => [r.id, r] as const));
  const sources: [ListingKind, ValidationRecord[], Map<string, ValidationRecord>][] = [
    ["sold", rowsToRecords(input.sold, VALIDATION_COLUMNS), earlier(input.soldResults)],
    ["active", rowsToRecords(input.active, VALIDATION_COLUMNS), earlier(input.activeResults)],
  ];
  const records: MixedRecord[] = [];
  const byKey = new Map<string, MixedRecord>();
  let deduplicated = 0;
  for (const [kind, rows, prior] of sources) {
    for (const r of rows) {
      const p = prior.get(r.id);
      const judgement = p?.judgement.trim() ? p.judgement : r.judgement;
      const notes = p?.notes.trim() ? p.notes : r.notes;
      const rec: MixedRecord = { ...r, id: prefix(kind, r.id), judgement, notes, listing_kind: kind };
      const key = r.listing_url ? dedupeKey(r) : null;
      const first = key ? byKey.get(key) : undefined;
      if (first) {
        deduplicated++;
        if (!first.judgement.trim() && rec.judgement.trim()) first.judgement = rec.judgement;
        if (!first.notes.trim() && rec.notes.trim()) first.notes = rec.notes;
        continue;
      }
      if (key) byKey.set(key, rec);
      records.push(rec);
    }
  }
  const count = (kind: ListingKind, decision?: string) =>
    records.filter(r => r.listing_kind === kind && (decision === undefined || r.decision === decision)).length;
  const hasImg = (u: string) => /^https:\/\//i.test(u);
  return {
    records,
    stats: {
      sold: count("sold"),
      active: count("active"),
      accepted: { sold: count("sold", "accepted"), active: count("active", "accepted") },
      rejected: { sold: count("sold", "rejected"), active: count("active", "rejected") },
      carried: records.filter(r => r.judgement.trim()).length,
      deduplicated,
      missingPinImage: records.filter(r => !hasImg(r.pin_image_url)).length,
      missingListingImage: records.filter(r => !hasImg(r.listing_image_url)).length,
      missingEither: records.filter(r => !hasImg(r.pin_image_url) || !hasImg(r.listing_image_url)).length,
    },
  };
}

export interface SplitInput {
  /** The exported combined sheet (header first). */
  combined: readonly (readonly string[])[];
  sold: readonly (readonly string[])[];
  active: readonly (readonly string[])[];
  soldResults?: readonly (readonly string[])[];
  activeResults?: readonly (readonly string[])[];
}

export interface SplitOutput {
  /** validation-results.csv rows (header first), original ids. */
  soldResults: string[][];
  /** active-validation-results.csv rows (header first), original ids. */
  activeResults: string[][];
  judged: { sold: number; active: number };
}

export function splitValidation(input: SplitInput): SplitOutput {
  const combined = rowsToRecords(input.combined, MIXED_COLUMNS);
  const byId = new Map(combined.map(r => [r.id, r] as const));
  const byKey = new Map<string, MixedRecord>();
  for (const r of combined) if (r.listing_url && !byKey.has(dedupeKey(r))) byKey.set(dedupeKey(r), r);
  const one = (kind: ListingKind, base: readonly (readonly string[])[], prior?: readonly (readonly string[])[]) => {
    const priorRecs = rowsToRecords(prior ?? [], VALIDATION_COLUMNS);
    const priorById = new Map(priorRecs.map(r => [r.id, r] as const));
    const baseRecs = rowsToRecords(base, VALIDATION_COLUMNS);
    const seen = new Set(baseRecs.map(r => r.id));
    const out = [...baseRecs, ...priorRecs.filter(r => !seen.has(r.id))].map(r => {
      // A listing shown once for two ids (de-duplicated) is matched by pin + listing URL.
      const c = byId.get(prefix(kind, r.id)) ?? (r.listing_url ? byKey.get(dedupeKey(r)) : undefined);
      const p = priorById.get(r.id);
      const pick = (f: "judgement" | "notes") => [c?.[f], p?.[f], r[f]].find(v => v && v.trim()) ?? "";
      return { ...r, judgement: pick("judgement"), notes: pick("notes") };
    });
    return { rows: [[...VALIDATION_COLUMNS], ...out.map(r => VALIDATION_COLUMNS.map(col => r[col]))], judged: out.filter(r => r.judgement.trim()).length };
  };
  const s = one("sold", input.sold, input.soldResults);
  const a = one("active", input.active, input.activeResults);
  return { soldResults: s.rows, activeResults: a.rows, judged: { sold: s.judged, active: a.judged } };
}
