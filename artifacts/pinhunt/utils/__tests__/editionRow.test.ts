import { editionTypeAddsInfo } from '../editionRow';

describe('editionTypeAddsInfo', () => {
  it.each([
    ['Open Edition', null, false],
    ['open edition', undefined, false],
    ['LE 2500', 2500, false],
    ['LE 2,500', 2500, false],
    ['Limited Edition 2500', 2500, false],
    ['', 2500, false],
    [null, null, false],
  ])('%p with size %p repeats the size row', (edition, size, expected) => {
    expect(editionTypeAddsInfo(edition, size)).toBe(expected);
  });

  it.each([
    ['LE 2000', 2500],
    ['Limited Release', null],
    ['Limited Release', 500],
    ['Open Edition', 500], // contradicts the size: keep both so the conflict is visible
    ['LE 2500', null],
  ])('%p with size %p is kept', (edition, size) => {
    expect(editionTypeAddsInfo(edition, size)).toBe(true);
  });
});
