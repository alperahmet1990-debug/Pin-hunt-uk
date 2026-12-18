import React from 'react';
import { render, screen } from '@testing-library/react-native';
import EbaySellerPhotosScreen from '../app/admin/ebay-photos';
import { normTurn, turnedSize } from '../components/admin/BulkCropModal';
import { OUTLINE_R, shapeStroke, strokeFor } from '../components/admin/KeepModal';

// Admin → eBay Seller Photos: its own page for the eBay seller photo review.
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'token' } }) }));
jest.mock('@/components/admin/live/EbayReviewPanel', () => {
  const { Text } = jest.requireActual('react-native');
  return { EbayReviewPanel: ({ sellerLayout }: { sellerLayout?: string }) => <Text>{`panel:${sellerLayout}`}</Text> };
});

describe('eBay Seller Photos page', () => {
  it('shows the eBay review with a chip per seller, and says what the page is for', async () => {
    await render(<EbaySellerPhotosScreen />);
    expect(screen.getByText('panel:chips')).toBeTruthy();
    expect(screen.getByText(/Photos taken from eBay sellers/)).toBeTruthy();
  });
});

describe('straighten maths', () => {
  it('a turned photo grows to fit; a quarter turn swaps the sides', () => {
    expect(turnedSize(400, 200, 0)).toEqual({ w: 400, h: 200 });
    const q = turnedSize(400, 200, 90);
    expect([Math.round(q.w), Math.round(q.h)]).toEqual([200, 400]);
    const d = turnedSize(200, 200, 45);
    expect(Math.round(d.w)).toBe(283);
  });

  it('keeps a turn within -180…180', () => {
    expect(normTurn(270)).toBe(-90);
    expect(normTurn(-190)).toBe(170);
    expect(normTurn(1.04)).toBe(1);
  });
});

describe('keep brush strokes', () => {
  it('a shape is a filled outline: square corners, equal-sided circle, oval fits the drag', () => {
    const sq = shapeStroke('square', [0.1, 0.1], [0.5, 0.3], 400, 200)!;
    expect(sq).toMatchObject({ r: OUTLINE_R, fill: true });
    // 160 px wide drag, 40 px tall: a square of 160 px, but only 180 px of room below → 160.
    expect(sq.points).toEqual([[0.1, 0.1], [0.5, 0.1], [0.5, 0.9], [0.1, 0.9], [0.1, 0.1]]);
    const c = shapeStroke('circle', [0.5, 0.5], [0.9, 0.9], 400, 200)!;
    const xs = c.points.map((p) => p[0] * 400), ys = c.points.map((p) => p[1] * 200);
    // Only 100 px of room below the start, so the circle is 100 px across both ways.
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(100, 0);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(100, 0);
    const o = shapeStroke('oval', [0.9, 0.8], [0.1, 0.2], 400, 200)!;
    expect(Math.min(...o.points.map((p) => p[0]))).toBeCloseTo(0.1, 3);
    expect(Math.max(...o.points.map((p) => p[1]))).toBeCloseTo(0.8, 3);
    expect(o.points.length).toBeGreaterThan(40);
    expect(shapeStroke('oval', [0.5, 0.5], [0.505, 0.9], 400, 200)).toBeNull();
    expect(shapeStroke('rect', [0.1, 0.1], [0.5, 0.3], 400, 200)!.points).toEqual([[0.1, 0.1], [0.5, 0.1], [0.5, 0.3], [0.1, 0.3], [0.1, 0.1]]);
  });
  it('an outline is thin and filled inside; paint keeps; unpaint takes away', () => {
    const pts: Array<[number, number]> = [[0, 0], [1, 0], [1, 1]];
    expect(strokeFor('outline', 0.05, pts)).toEqual({ r: OUTLINE_R, points: pts, fill: true });
    expect(strokeFor('paint', 0.05, pts)).toEqual({ r: 0.05, points: pts });
    expect(strokeFor('unpaint', 0.025, pts)).toEqual({ r: 0.025, points: pts, cut: true });
  });
});

describe('eraser strokes', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { addPoint, strokePath } = require('../components/admin/EraseModal') as typeof import('../components/admin/EraseModal');
  it('keeps a point only when it has moved, rounded to a ten-thousandth', () => {
    let pts = addPoint([], [0.123456, 0.5]);
    expect(pts).toEqual([[0.1235, 0.5]]);
    expect(addPoint(pts, [0.124, 0.5])).toBe(pts);
    pts = addPoint(pts, [0.2, 0.5]);
    expect(pts).toHaveLength(2);
  });
  it('draws a stroke as a path at the size shown', () => {
    expect(strokePath([[0, 0], [0.5, 1]], 200, 100)).toBe('M0.0 0.0L100.0 100.0');
  });
});
