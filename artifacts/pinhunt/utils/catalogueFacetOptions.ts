/**
 * Browse Catalogue filter choices from the server's facets (#976).
 */
import type { CatalogueBrowseFacets } from '@workspace/pin-repository';
import { EDITION_OPTIONS, editionLabel } from './editionLabel';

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
