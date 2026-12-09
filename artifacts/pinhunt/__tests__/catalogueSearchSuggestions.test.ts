import {
  haveBySetName, setSuggestionDetail, suggestCharacters, suggestSets,
} from '@/utils/catalogueSearchSuggestions';
import { MAX_RECENT_SEARCHES, withRecent } from '@/utils/recentSearches';

const row = (title: string, allCharacters?: string, mainCharacter?: string) =>
  ({ id: title, title, setName: 'S', allCharacters, mainCharacter });

describe('catalogue search suggestions (#987)', () => {
  it('sets: forgiving name match, best first, at most 3, with what the collector has', () => {
    const sets = [
      ['WDW Hidden Disney Series 2026 Wave A: Cupcakes', 8],
      ['Walt Disney World Hidden Mickey 2023', 30],
      ['Hidden Mickey 2020', 25],
      ['Hidden Mickey 2019', 20],
      ['Animal Kingdom Hidden Mickey', 12],
      ['Stitch Crashes Disney', 10],
    ] as const;
    const have = new Map([['Hidden Mickey 2020', 3]]);
    expect(suggestSets(sets, 'hiden mickey', have).map(s => s.name)).toEqual([
      'Walt Disney World Hidden Mickey 2023', 'Hidden Mickey 2020', 'Hidden Mickey 2019',
    ]);
    expect(suggestSets(sets, 'wdw hidden disney 2026', have)).toEqual([
      { name: 'WDW Hidden Disney Series 2026 Wave A: Cupcakes', total: 8, have: 0 },
    ]);
    expect(suggestSets(sets, 'hidden mickey 2020', have)[0]).toEqual({ name: 'Hidden Mickey 2020', total: 25, have: 3 });
    expect(suggestSets(sets, '  ', have)).toEqual([]);
  });

  it('characters: from all_characters or the main character, matching names, most pins first', () => {
    const rows = [
      row('a', 'Stitch, Angel'), row('b', 'Stitch; Lilo'), row('c', undefined, 'Stitch'),
      row('d', 'Angel'), row('e', ''), row('f', 'Experiment 626'),
    ];
    expect(suggestCharacters(rows, 'stitch')).toEqual(['Stitch']);
    expect(suggestCharacters(rows, 'angle')).toEqual(['Angel']); // two letters swapped: one slip (#981)
    expect(suggestCharacters(rows, 'xyzzy')).toEqual([]);
    expect(suggestCharacters(rows, 'angel')).toEqual(['Angel']);
    expect(suggestCharacters(rows, '')).toEqual([]);
  });

  it('counts the collector\'s pins by set', () => {
    expect([...haveBySetName([{ collection: 'A' }, { collection: 'A' }, { collection: 'B' }, { collection: '' }, {}])])
      .toEqual([['A', 2], ['B', 1]]);
  });

  it('describes a set: what you have of it, else its size', () => {
    expect(setSuggestionDetail({ name: 'x', total: 12, have: 2 })).toBe('You have 2 of 12');
    expect(setSuggestionDetail({ name: 'x', total: 12, have: 0 })).toBe('12 pins');
    expect(setSuggestionDetail({ name: 'x', total: 1, have: 0 })).toBe('1 pin');
    expect(setSuggestionDetail({ name: 'x', total: null, have: 2 })).toBe('You have 2');
    expect(setSuggestionDetail({ name: 'x', total: null, have: 0 })).toBe('Set');
  });
});

describe('recent searches (#987)', () => {
  it('puts the newest first, once whatever its case, trimmed, at most 8', () => {
    expect(withRecent(['stitch', 'Mickey'], ' mickey  ears ')).toEqual(['mickey ears', 'stitch', 'Mickey']);
    expect(withRecent(['stitch', 'Mickey'], 'MICKEY')).toEqual(['MICKEY', 'stitch']);
    expect(withRecent(['a'], '   ')).toEqual(['a']);
    const many = Array.from({ length: 10 }, (_, i) => `s${i}`);
    expect(withRecent(many, 'new')).toHaveLength(MAX_RECENT_SEARCHES);
  });
});
