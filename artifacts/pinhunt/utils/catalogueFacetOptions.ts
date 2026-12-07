/**
 * Browse Catalogue filter choices from the server's facets (#976).
 */
import type { CatalogueBrowseFacets } from '@workspace/pin-repository';
import { EDITION_OPTIONS, editionLabel, editionStoredValues } from './editionLabel';

export type FilterItem = { value: string; label: string; count?: number };

/**
 * Filter choices from the server's facets (#976): only choices that still
 * have pins, with counts. A choice already picked stays listed (count 0 if
 * it no longer matches) so it can be seen and changed. Editions group the
 * stored spellings of each option (utils/editionLabel.ts).
 */
export function facetOptions(
  facets: CatalogueBrowseFacets,
  picked: { setName: string | null; year: number | null; edition: string | null },
): Record<'set' | 'year' | 'edition', FilterItem[]> {
  const set: FilterItem[] = facets.sets.map(f => ({ value: f.value, label: f.value, count: f.count }));
  if (picked.setName !== null && !set.some(i => i.value === picked.setName)) {
    set.push({ value: picked.setName, label: picked.setName, count: 0 });
  }
  set.sort((a, b) => a.label.localeCompare(b.label));

  const year: FilterItem[] = facets.years.map(f => ({ value: String(f.value), label: String(f.value), count: f.count }));
  if (picked.year !== null && !facets.years.some(f => f.value === picked.year)) {
    year.push({ value: String(picked.year), label: String(picked.year), count: 0 });
  }
  year.sort((a, b) => Number(b.value) - Number(a.value));

  const stored = new Map(facets.editions.map(f => [f.value, f.count]));
  const edition = EDITION_OPTIONS
    .map(o => ({ value: o.key, label: o.label, count: o.stored.reduce((n, v) => n + (stored.get(v) ?? 0), 0) }))
    .filter(o => o.count > 0 || o.value === picked.edition);
  if (picked.edition !== null && !edition.some(o => o.value === picked.edition)) {
    edition.push({ value: picked.edition, label: editionLabel(picked.edition), count: stored.get(picked.edition) ?? 0 });
  }
  return { set, year, edition };
}

/**
 * How many pins match the filters, read from facets loaded with those same
 * filters (#986), or null when the facets can't say (no set, year or edition
 * chosen, or a chosen set beyond a capped set list): ask for a count instead.
 *
 * Each facet list applies every filter except its own, so the count for the
 * chosen value of one list is the count for all the filters together. Pins
 * with no edition or year are left out of those lists, which is right: they
 * don't match a chosen edition or year either.
 */
export function countFromFacets(
  facets: CatalogueBrowseFacets,
  f: { setName: string | null; year: number | null; edition: string | null },
): number | null {
  if (f.edition !== null) {
    const stored = new Set(editionStoredValues(f.edition) ?? [f.edition]);
    return facets.editions.reduce((n, e) => n + (stored.has(e.value) ? e.count : 0), 0);
  }
  if (f.year !== null) return facets.years.find(y => y.value === f.year)?.count ?? 0;
  if (f.setName !== null) {
    const hit = facets.sets.find(s => s.value === f.setName);
    if (hit) return hit.count;
    return facets.setsTruncated ? null : 0;
  }
  return null;
}
