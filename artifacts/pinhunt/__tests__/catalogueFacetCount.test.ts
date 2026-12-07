import { countFromFacets } from '@/utils/catalogueFacetOptions';

// #986: "Show N pins" reads its count from the facets loaded for the draft
// filters when it can, and asks for a count otherwise (null).
const facets = {
  sets: [{ value: 'Festive 2025', count: 3 }, { value: 'Hidden Disney 2026', count: 40 }],
  setsTruncated: false,
  years: [{ value: 2026, count: 40 }, { value: 2025, count: 3 }],
  editions: [{ value: 'Limited Edition', count: 20 }, { value: 'limited_edition', count: 4 }, { value: 'Open Edition', count: 19 }],
};
const none = { setName: null, year: null, edition: null };

describe('countFromFacets (#986)', () => {
  it('adds up every stored spelling of the chosen edition', () => {
    expect(countFromFacets(facets, { ...none, edition: 'limited_edition' })).toBe(24);
    expect(countFromFacets(facets, { ...none, edition: 'mystery' })).toBe(0);
  });

  it('uses the chosen year, then the chosen set', () => {
    expect(countFromFacets(facets, { ...none, year: 2025 })).toBe(3);
    expect(countFromFacets(facets, { ...none, year: 1999 })).toBe(0);
    expect(countFromFacets(facets, { ...none, setName: 'Hidden Disney 2026' })).toBe(40);
    expect(countFromFacets(facets, { ...none, setName: 'Gone' })).toBe(0);
  });

  it('the edition wins when several are chosen (its list applies the others)', () => {
    expect(countFromFacets(facets, { setName: 'Hidden Disney 2026', year: 2026, edition: 'open_edition' })).toBe(19);
  });

  it('cannot say with nothing chosen, or for a set beyond a capped list', () => {
    expect(countFromFacets(facets, none)).toBeNull();
    expect(countFromFacets({ ...facets, setsTruncated: true }, { ...none, setName: 'Zzz' })).toBeNull();
  });
});
