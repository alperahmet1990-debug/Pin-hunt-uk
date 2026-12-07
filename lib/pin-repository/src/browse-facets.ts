/**
 * Browse Catalogue filter choices with pin counts (#976).
 *
 * parseCatalogueBrowseFacets reads the jsonb from catalogue_browse_facets()
 * (migration 109). computeCatalogueBrowseFacets builds the same answer from
 * rows already in memory (mock mode, no Supabase).
 */
import type { CatalogueBrowseFacets, CatalogueBrowseFacetsQuery, CatalogueBrowsePin, CatalogueFacetCount } from './types';

function pairs<T extends string | number>(raw: unknown, isValue: (v: unknown) => v is T): CatalogueFacetCount<T>[] {
  if (!Array.isArray(raw)) return [];
  const out: CatalogueFacetCount<T>[] = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const [value, count] = item as [unknown, unknown];
    const n = Number(count);
    if (isValue(value) && Number.isFinite(n) && n > 0) out.push({ value, count: n });
  }
  return out;
}

const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isYear = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** The function's jsonb ({ sets, sets_truncated, years, editions } of [value, count] pairs). */
export function parseCatalogueBrowseFacets(raw: unknown): CatalogueBrowseFacets {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    sets: pairs(o.sets, isText),
    setsTruncated: o.sets_truncated === true,
    years: pairs(o.years, isYear),
    editions: pairs(o.editions, isText),
  };
}

function tally<T extends string | number>(values: Array<T | undefined>): CatalogueFacetCount<T>[] {
  const counts = new Map<T, number>();
  for (const v of values) if (v !== undefined && v !== '') counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts.entries()].map(([value, count]) => ({ value, count }));
}

/**
 * Facets from rows in memory. `rows` must already match the search words;
 * set, year and editions are applied here, each list ignoring its own.
 * Rows with the 'Uncategorised' display set are counted but not listed as a set.
 */
export function computeCatalogueBrowseFacets(
  rows: CatalogueBrowsePin[],
  q: Omit<CatalogueBrowseFacetsQuery, 'query'>,
): CatalogueBrowseFacets {
  const editions = q.editions?.length ? new Set(q.editions) : null;
  const setOk = (r: CatalogueBrowsePin) => q.setName === undefined || r.setName === q.setName;
  const yearOk = (r: CatalogueBrowsePin) => q.year === undefined || r.releaseYear === q.year;
  const editionOk = (r: CatalogueBrowsePin) => !editions || (r.edition !== undefined && editions.has(r.edition));
  return {
    sets: tally(rows.filter(r => r.setName !== 'Uncategorised' && yearOk(r) && editionOk(r)).map(r => r.setName))
      .sort((a, b) => a.value.localeCompare(b.value)),
    setsTruncated: false,
    years: tally(rows.filter(r => setOk(r) && editionOk(r)).map(r => r.releaseYear)).sort((a, b) => b.value - a.value),
    editions: tally(rows.filter(r => setOk(r) && yearOk(r)).map(r => r.edition))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)),
  };
}
