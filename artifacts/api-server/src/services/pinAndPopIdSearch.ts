/**
 * Pin & Pop ids in the admin "which pin is it?" searches (Bulk Image Matcher,
 * Review hub "Different pin", board scans).
 *
 * An admin can type or paste:
 *   - a pinandpop.com pin page address, "P&P 102829", "Pin & Pop #102829"
 *     → that Pin & Pop pin only;
 *   - just the number, "102829" or "#102829" → that Pin & Pop pin first,
 *     then the usual word search (FiGPiN numbers are in titles: "Stitch (#1783)");
 *   - a PinHunt id, "PHUK-10102829" → that pin.
 *
 * A Pin & Pop pin is found two ways, both kept: catalogue pins linked to it
 * (pins.external_identifiers / pin_external_ids, for pins that existed before
 * the import) and the imported PHUK-(10000000 + id) pin (#998's idSearch).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { idSearch } from "@workspace/pin-repository";

/**
 * A Pin & Pop pin id from what an admin pasted: a pinandpop.com pin page
 * address, or "P&P 12345" / "pin & pop #12345". Null for anything else.
 */
export function parsePinAndPopRef(input: string): string | null {
  const s = input.trim();
  const url = /^(?:https?:\/\/)?(?:www\.)?pinandpop\.com\/pins\/(\d{1,10})(?:[/?#].*)?$/i.exec(s);
  if (url) return url[1];
  const named = /^(?:p\s*&\s*p|pnp|pin\s*(?:&|and)\s*pop|pinandpop)\s*#?\s*(\d{1,10})$/i.exec(s);
  return named ? named[1] : null;
}

export interface IdQuery {
  /** The Pin & Pop id asked for, or null for a PinHunt id. */
  pinAndPopId: string | null;
  /** The PinHunt id to look up directly, if any. */
  pinhuntId: string | null;
  /** Just a number: also search it as words, and only claim a Pin & Pop link when it found one. */
  alsoWords: boolean;
}

/** Imported Pin & Pop pins are PHUK-(10000000 + id); ids past 7 digits have no such pin. */
function importedPinhuntId(pinAndPopId: string): string | null {
  const n = Number(pinAndPopId);
  return Number.isInteger(n) && n > 0 && n <= 9_999_999 ? `PHUK-${10_000_000 + n}` : null;
}

/** What an id-shaped search asks for, or null when it should search as words. */
export function idQuery(raw: string): IdQuery | null {
  const s = raw.trim();
  const ref = parsePinAndPopRef(s);
  if (ref) return { pinAndPopId: ref, pinhuntId: importedPinhuntId(ref), alsoWords: false };
  const id = idSearch(s);
  if (!id) return null;
  if (!id.titleNumber) return { pinAndPopId: null, pinhuntId: id.pinhuntId, alsoWords: false };
  return { pinAndPopId: id.titleNumber, pinhuntId: id.pinhuntId, alsoWords: /^#?\s*\d+$/.test(s) };
}

/**
 * idQuery for a search that may be inside a set: there, only a pasted Pin & Pop
 * page or a named id ("P&P 12345") is an id; a number or PHUK id is words in
 * the set, as before.
 */
export function idQueryFor(raw: string, set: string | null | undefined): IdQuery | null {
  if (!set) return idQuery(raw);
  return parsePinAndPopRef(raw) ? idQuery(raw) : null;
}

/** Catalogue pins linked to a Pin & Pop pin id (pins.external_identifiers or pin_external_ids). */
export async function linkedPinhuntIds(db: SupabaseClient, pinAndPopId: string): Promise<string[]> {
  const ids = new Set<string>();
  const direct = await db.from("pins").select("pinhunt_id").eq("external_identifiers->>pin_and_pop", pinAndPopId).limit(5);
  for (const r of (direct.data ?? []) as Array<{ pinhunt_id: string }>) ids.add(r.pinhunt_id);
  const links = await db.from("pin_external_ids").select("pin_id").eq("source", "pin_and_pop").eq("external_id", pinAndPopId).limit(5);
  const uuids = ((links.data ?? []) as Array<{ pin_id: string }>).map((r) => r.pin_id);
  if (uuids.length) {
    const rows = await db.from("pins").select("pinhunt_id").in("id", uuids);
    for (const r of (rows.data ?? []) as Array<{ pinhunt_id: string }>) ids.add(r.pinhunt_id);
  }
  return [...ids];
}

/**
 * PinHunt ids to fetch for an id query: the pins linked to the Pin & Pop id,
 * then the imported pin (it may not exist; the caller's fetch drops it).
 */
export async function pinhuntIdsFor(q: IdQuery, db: SupabaseClient): Promise<string[]> {
  const ids = q.pinAndPopId ? await linkedPinhuntIds(db, q.pinAndPopId) : [];
  if (q.pinhuntId && !ids.includes(q.pinhuntId)) ids.push(q.pinhuntId);
  return ids;
}

/** A pinandpop.com page for an id. */
export function pinAndPopPageUrl(pinAndPopId: string): string {
  return `https://pinandpop.com/pins/${pinAndPopId}`;
}

/** Id matches first, then word matches, without repeats. */
export function mergeById<T extends { id: string }>(first: T[], then: T[], max: number): T[] {
  const seen = new Set(first.map((p) => p.id));
  return [...first, ...then.filter((p) => !seen.has(p.id))].slice(0, max);
}
