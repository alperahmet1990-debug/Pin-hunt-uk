import { filterByLabel, normaliseForSearch } from '../filterSearch';

const items = (...labels: string[]) => labels.map(label => ({ value: label, label }));
const labels = (xs: Array<{ label: string }>) => xs.map(x => x.label);

const SETS = items(
  'WDW Hidden Disney Series 2026 Wave A',
  'Hidden Disney 2025',
  'Walt Disney World Hidden Disney 2026 - Wave B',
  'DLP Hidden Mickey 2026',
  "Mickey's Very Merry Christmas Party 2024",
  'Disneyland Paris 30th Anniversary',
);

describe('filterByLabel', () => {
  it('empty query keeps the list as is', () => {
    expect(filterByLabel(SETS, '  ')).toBe(SETS);
  });

  it('words in any order, with words left out of the label in between', () => {
    expect(labels(filterByLabel(SETS, 'Wdw hidden disney 2026'))).toEqual([
      'WDW Hidden Disney Series 2026 Wave A',
      'Walt Disney World Hidden Disney 2026 - Wave B',
    ]);
    expect(labels(filterByLabel(SETS, '2026 hidden disney'))).toContain('WDW Hidden Disney Series 2026 Wave A');
  });

  it('park short forms and full names match each other', () => {
    expect(labels(filterByLabel(SETS, 'walt disney world hidden'))).toEqual([
      'Walt Disney World Hidden Disney 2026 - Wave B',
      'WDW Hidden Disney Series 2026 Wave A',
    ]);
    expect(labels(filterByLabel(SETS, 'disneyland paris')).sort()).toEqual([
      'DLP Hidden Mickey 2026',
      'Disneyland Paris 30th Anniversary',
    ]);
  });

  it('every listed short form matches its full name, both ways', () => {
    const pairs: Array<[string, string]> = [
      ['WDW', 'Walt Disney World'], ['DLR', 'Disneyland Resort'], ['DLP', 'Disneyland Paris'],
      ['DCA', 'Disney California Adventure'], ['HKDL', 'Hong Kong Disneyland'], ['TDR', 'Tokyo Disney Resort'],
      ['SDR', 'Shanghai Disney Resort'], ['LE', 'Limited Edition'], ['OE', 'Open Edition'],
    ];
    for (const [short, full] of pairs) {
      expect(labels(filterByLabel(items(`${full} Icons`), short.toLowerCase()))).toEqual([`${full} Icons`]);
      expect(labels(filterByLabel(items(`${short} Icons`), full))).toEqual([`${short} Icons`]);
    }
  });

  it('a short form matches whole words only (#984 review)', () => {
    const list = items('Limited Release Castle', 'Jungle Cruise', 'Limited Edition 2024', 'LE 2025', 'Shoe Box', 'Le Château de la Belle');
    expect(labels(filterByLabel(list, 'limited edition')).sort()).toEqual(['LE 2025', 'Limited Edition 2024']);
    expect(labels(filterByLabel(list, 'le')).sort()).toEqual(['LE 2025', 'Le Château de la Belle', 'Limited Edition 2024']);
    expect(labels(filterByLabel(list, 'open edition'))).toEqual([]);
    // French "Le" is a word, not Limited Edition (#984 second review).
    expect(labels(filterByLabel(list, 'le chateau'))).toEqual(['Le Château de la Belle']);
  });

  it('ignores case, accents and punctuation', () => {
    expect(labels(filterByLabel(SETS, 'mickeys very merry'))).toEqual(["Mickey's Very Merry Christmas Party 2024"]);
    expect(labels(filterByLabel(items('Café Orléans'), 'cafe orleans'))).toEqual(['Café Orléans']);
  });

  it('filler words like "series" and "set" may be missing from the label', () => {
    expect(labels(filterByLabel(SETS, 'hidden disney set 2025'))).toEqual(['Hidden Disney 2025']);
    for (const filler of ['series', 'collection', 'pins']) {
      expect(labels(filterByLabel(SETS, `hidden disney ${filler} 2025`))).toEqual(['Hidden Disney 2025']);
    }
  });

  it('a longer word may be one letter off; numbers must be exact', () => {
    expect(labels(filterByLabel(SETS, 'hiden disnye 2025'))).toEqual(['Hidden Disney 2025']);
    expect(labels(filterByLabel(SETS, 'hidden disney 2027'))).toEqual([]);
  });

  it('word starts rank above matches inside words and typos', () => {
    const list = items('Superstar Parade', 'Star Wars Galaxy', 'Stra Tours');
    expect(labels(filterByLabel(list, 'star'))).toEqual(['Star Wars Galaxy', 'Superstar Parade']);
    expect(labels(filterByLabel(items('Parade of Stars', 'Paarade Classics'), 'parade'))).toEqual(['Parade of Stars', 'Paarade Classics']);
  });

  it('puts the exact phrase first', () => {
    expect(labels(filterByLabel(SETS, 'hidden mickey'))[0]).toBe('DLP Hidden Mickey 2026');
  });

  it('still finds a fragment inside a word', () => {
    expect(labels(filterByLabel(SETS, 'iversary'))).toEqual(['Disneyland Paris 30th Anniversary']);
  });
});

describe('normaliseForSearch', () => {
  it('folds punctuation and accents into plain words', () => {
    expect(normaliseForSearch("  Mickey's – Hidden/Disney (Café) ")).toBe('mickeys hidden disney cafe');
  });
});
