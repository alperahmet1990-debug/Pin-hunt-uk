import React from 'react';
import { render, screen } from '@testing-library/react-native';
import EbaySellerPhotosScreen from '../app/admin/ebay-photos';
import { normTurn, turnedSize } from '../components/admin/BulkCropModal';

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
