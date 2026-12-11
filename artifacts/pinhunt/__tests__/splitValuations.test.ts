import { splitValuations } from '../hooks/useSoldPrices';

// Sold and asking stay apart: an asking-based v2 value is never "Sold".
const base = { market: 'UK', currency: 'GBP', low: 10, high: 30, calculatedAt: '2026-12-10T00:00:00Z' };

describe('splitValuations (market-valuations answer)', () => {
  it('old shape (no basis or provenance): a value with sales is sold', () => {
    const { sold, asking } = splitValuations({ valuations: [{ ...base, fair: 24.6, soldCount: 7, activeCount: 0, confidence: { score: 0.8, band: 'high' } }] });
    expect(sold).toHaveLength(1);
    expect(sold[0]).toMatchObject({ market: 'UK', fair: 24.6, soldCount: 7, confidence: 'high', sourceLabels: [] });
    expect(asking).toEqual([]);
  });

  it('old shape: active listings only (no sales) is neither sold nor an asking estimate', () => {
    expect(splitValuations({ valuations: [{ ...base, fair: 20, soldCount: 0, activeCount: 6 }] })).toEqual({ sold: [], asking: [] });
    expect(splitValuations({ valuations: [{ ...base, basis: 'listings', fair: 20, soldCount: 2, activeCount: 6 }] }).sold).toEqual([]);
  });

  it('new shape: sold basis with evidence labels stays sold', () => {
    const { sold } = splitValuations({ valuations: [{ ...base, basis: 'sold', fair: 24.6, soldCount: 7, confidenceLabel: 'sold_medium',
      evidenceSources: [{ marketplace: 'ebay', market: 'UK', evidenceType: 'sold', count: 7, label: 'Sold on eBay UK' }] }] });
    expect(sold[0]).toMatchObject({ confidence: 'sold_medium', sourceLabels: ['Sold on eBay UK'] });
  });

  it.each(['asking_estimate', 'listings_offer_adjusted'])('new shape: %s goes to the asking group as an offer-adjusted estimate', basis => {
    const { sold, asking } = splitValuations({ valuations: [{ ...base, basis, fair: 21.25, soldCount: 0, activeCount: 5, nSupporting: 5, offerDiscount: 0.15,
      evidenceSources: [{ marketplace: 'vinted', market: 'UK', evidenceType: 'asking', count: 5 }] }] });
    expect(sold).toEqual([]);
    expect(asking).toEqual([{ market: 'UK', currency: 'GBP', basis: 'listings_offer_adjusted', estimate: 21.25, indicative: null, nSupporting: 5,
      offerDiscount: 0.15, sources: [{ label: 'Listed on Vinted UK', count: 5 }], evidenceRefreshedAt: null }]);
  });

  it.each(['asking_indicative', 'single_listing'])('new shape: %s goes to the asking group as an indicative listing, even with sales recorded', basis => {
    const { sold, asking } = splitValuations({ valuations: [{ ...base, market: 'FR', currency: 'EUR', basis, fair: 12.5, soldCount: 1, nSupporting: 1 }] });
    expect(sold).toEqual([]);
    expect(asking[0]).toMatchObject({ market: 'FR', currency: 'EUR', basis: 'single_listing', estimate: null, indicative: 12.5, nSupporting: 1 });
  });
});
