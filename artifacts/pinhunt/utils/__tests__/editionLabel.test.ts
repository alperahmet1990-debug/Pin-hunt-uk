import { EDITION_OPTIONS, editionLabel, editionStoredValues } from '../editionLabel';

describe('editionLabel', () => {
  it('offers the five fixed options in order', () => {
    expect(EDITION_OPTIONS.map(o => o.label)).toEqual([
      'Open Edition', 'Limited Edition', 'Limited Release', 'Mystery', 'Hidden Disney',
    ]);
  });

  it('maps an option to both its label and snake_case spellings', () => {
    expect(editionStoredValues('limited_edition')).toEqual(['Limited Edition', 'limited_edition']);
    expect(editionStoredValues('hidden_disney')).toEqual(['Hidden Disney', 'hidden_disney']);
  });

  it('returns null for a key that is not an option', () => {
    expect(editionStoredValues('Chaser')).toBeNull();
  });

  it('labels snake_case and label spellings alike, never showing raw codes', () => {
    expect(editionLabel('limited_edition')).toBe('Limited Edition');
    expect(editionLabel('Limited Edition')).toBe('Limited Edition');
    expect(editionLabel('unknown')).toBe('Unknown');
    expect(editionLabel('LE 500')).toBe('LE 500');
  });
});
