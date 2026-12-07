import { CATALOGUE_MAKERS, makerOrFilter, matchesMaker } from '@workspace/pin-repository';
import { idSearch } from '../../../../lib/pin-repository/src/supabase-repository';

// Browse Catalogue: the Maker filter (pins.brand is "Disney" on every Pin & Pop
// pin, so makers come from pins.origin and the set name) and Pin & Pop id search.
describe('catalogue makers', () => {
  it('offers Disney, Loungefly, BoxLunch and PALM', () => {
    expect(CATALOGUE_MAKERS.map(m => m.key)).toEqual(expect.arrayContaining(['disney', 'loungefly', 'boxlunch', 'palm']));
  });

  it('builds a PostgREST filter from origins and set names', () => {
    expect(makerOrFilter('loungefly')).toBe('origin.in.("Loungefly"),collection.ilike.%loungefly%');
    expect(makerOrFilter('boxlunch')).toBe('collection.ilike.%boxlunch%');
    expect(makerOrFilter('palm')).toBe('collection.ilike.%pink a la mode%');
    expect(makerOrFilter('disney')).toContain('"Disneyland Resort Paris"');
    expect(makerOrFilter('disney')).not.toContain('Disney Licensed');
    expect(makerOrFilter(null)).toBeUndefined();
    expect(makerOrFilter('nope')).toBeUndefined();
  });

  it('matches on the device the same way', () => {
    expect(matchesMaker('palm', { setName: 'Pink A La Mode (PALM) - Hercules Micro Mystery Series' })).toBe(true);
    expect(matchesMaker('loungefly', { origin: 'Loungefly', setName: 'Uncategorised' })).toBe(true);
    expect(matchesMaker('disney', { origin: 'Disney Licensed', setName: 'BoxLunch - Disney' })).toBe(false);
    expect(matchesMaker(null, { setName: 'Anything' })).toBe(true);
    // Mock/seed pins: the maker is in brand.
    expect(matchesMaker('boxlunch', { brand: 'BoxLunch', setName: 'Classics' })).toBe(true);
    expect(matchesMaker('loungefly', { brand: 'Loungefly', setName: 'Classics' })).toBe(true);
  });
});

describe('id search', () => {
  it.each(['102829', '#102829', 'P&P 102829', 'p & p #102829', 'Pin & Pop #102829', 'pin and pop 102829'])(
    'reads %s as Pin & Pop id 102829',
    q => expect(idSearch(q)).toEqual({ pinhuntId: 'PHUK-10102829', titleNumber: '102829' }),
  );

  it('reads a PinHunt id', () => {
    expect(idSearch(' phuk-10102829 ')).toEqual({ pinhuntId: 'PHUK-10102829' });
  });

  it('leaves words alone', () => {
    expect(idSearch('stitch')).toBeNull();
    expect(idSearch('stitch 2024')).toBeNull();
    expect(idSearch('0')).toBeNull();
    expect(idSearch('')).toBeNull();
  });
});
