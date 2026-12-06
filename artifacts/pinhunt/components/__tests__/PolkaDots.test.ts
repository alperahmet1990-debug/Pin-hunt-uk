import { dotOpacity, polkaDotGrid } from '../PolkaDots';

// The polka dots on the "Find a pin" card stay clear of its icon and words.

it('is full strength in the top-right corner and gone from the bottom-left half', () => {
  expect(dotOpacity(1, 0)).toBe(1);
  expect(dotOpacity(0, 1)).toBe(0);
  expect(dotOpacity(0.5, 0.5)).toBe(0);
  // The icon (top-left) and the start of the words (bottom-left).
  expect(dotOpacity(0.2, 0.25)).toBe(0);
  expect(dotOpacity(0.3, 0.8)).toBe(0);
});

it('puts no dot on the icon or the words of a typical card', () => {
  // A half-width Home card: 16 pt padding, a 44 pt icon at the top, two
  // lines of words along the bottom reaching about 85% of the way across.
  const width = 170;
  const height = 190;
  const icon = { left: 16, top: 18, right: 60, bottom: 62 };
  const words = { left: 16, top: 128, right: width * 0.85, bottom: height - 18 };
  const touches = (d: { cx: number; cy: number }, b: typeof icon) =>
    d.cx + 5.5 > b.left && d.cx - 5.5 < b.right && d.cy + 5.5 > b.top && d.cy - 5.5 < b.bottom;
  const dots = polkaDotGrid(width, height);
  expect(dots.length).toBeGreaterThan(5);
  for (const d of dots) {
    expect([d, touches(d, icon)]).toEqual([d, false]);
    expect([d, touches(d, words)]).toEqual([d, false]);
  }
});
