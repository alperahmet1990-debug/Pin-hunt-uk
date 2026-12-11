import React from 'react';
import { render, screen, within } from '@testing-library/react-native';
import { CollectionValueSummary, orderTotals } from '../components/CollectionValueSummary';
import { setFormatMarket } from '../utils/format';
import type { ValuedPin } from '../utils/valuationDisplay';

beforeEach(() => setFormatMarket('UK'));

const gbp = (value: number) => ({ value, currency: 'GBP' });
const usd = (value: number) => ({ value, currency: 'USD' });

const pins: ValuedPin[] = [
  { pinhuntId: 'a', qty: 2, sold: gbp(40), asking: gbp(30), personal: gbp(12.5) },
  { pinhuntId: 'b', qty: 1, sold: gbp(100), community: gbp(23) },
  { pinhuntId: 'c', qty: 1, sold: usd(50) },
  { pinhuntId: 'd', qty: 1 },
];

describe('CollectionValueSummary', () => {
  it('one total per kind and currency, with explicit coverage', async () => {
    await render(<CollectionValueSummary pins={pins} />);
    const sold = screen.getByTestId('value-total-sold-GBP');
    // 40×2 + 100 = 180 → ~£180; 2 of 4 pins valued; 3 copies.
    expect(within(sold).getByText('~£180')).toBeTruthy();
    expect(within(sold).getByText('2 of 4 pins valued · 3 copies')).toBeTruthy();
    expect(within(sold).getByText('Sold prices (GBP)')).toBeTruthy();
    expect(within(screen.getByTestId('value-total-sold-USD')).getByText('~$50')).toBeTruthy();
    expect(within(screen.getByTestId('value-total-asking-GBP')).getByText('~£60')).toBeTruthy();
    expect(within(screen.getByTestId('value-total-community-GBP')).getByText('~£25')).toBeTruthy();
  });

  it('personal totals are exact', async () => {
    await render(<CollectionValueSummary pins={pins} />);
    expect(within(screen.getByTestId('value-total-personal-GBP')).getByText('£25')).toBeTruthy();
  });

  it('never shows a combined or converted figure', async () => {
    await render(<CollectionValueSummary pins={pins} />);
    const all = screen.getAllByText(/[£$€]/).map(n => String(n.props.children));
    // Only the per-kind figures: no £ total of sold + asking, no $ → £.
    expect(all).toEqual(['~£180', '~$50', '~£60', '~£25', '£25']);
  });

  it('labels without currency when there is only one', async () => {
    await render(<CollectionValueSummary pins={[{ pinhuntId: 'a', qty: 1, sold: gbp(7.4) }, { pinhuntId: 'b', qty: 1 }]} />);
    const row = screen.getByTestId('value-total-sold-GBP');
    expect(within(row).getByText('Sold prices')).toBeTruthy();
    expect(within(row).getByText('~£7')).toBeTruthy();
    expect(within(row).getByText('1 of 2 pins valued')).toBeTruthy();
  });

  it('nothing valued says so', async () => {
    await render(<CollectionValueSummary pins={[{ pinhuntId: 'a', qty: 1 }]} />);
    expect(screen.getByTestId('collection-value-empty').props.children).toBe('No values yet · 0 of 1 pin valued');
  });

  it('home currency first within each kind', () => {
    const order = orderTotals([
      { kind: 'sold', currency: 'GBP', total: 1, pinsValued: 1, copiesValued: 1 },
      { kind: 'sold', currency: 'USD', total: 1, pinsValued: 1, copiesValued: 1 },
      { kind: 'asking', currency: 'EUR', total: 1, pinsValued: 1, copiesValued: 1 },
    ], 'USD');
    expect(order.map(t => `${t.kind}-${t.currency}`)).toEqual(['sold-USD', 'sold-GBP', 'asking-EUR']);
  });
});
