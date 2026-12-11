import { toAskingEstimates, toAskingRanges } from '../hooks/useAskingPrices';

describe('asking-prices answers, old and new (PR #1146 fields optional)', () => {
  it('old answer: ranges only, no estimates, no sources', () => {
    const body = { pinId: 'p1', asking: [{ kind: 'asking', market: 'UK', currency: 'GBP', low: 8, median: 11, high: 14, count: 9, latestSeenDate: '2026-12-05' }] };
    expect(toAskingEstimates(body)).toEqual([]);
    expect(toAskingRanges(body)).toEqual([{ market: 'UK', currency: 'GBP', low: 8, median: 11, high: 14, count: 9, latestSeenDate: '2026-12-05', sources: [] }]);
  });

  it('new answer: estimate with labelled evidence sources', () => {
    const [e] = toAskingEstimates({ estimates: [{
      kind: 'asking_estimate', market: 'UK', currency: 'GBP', basis: 'asking_estimate', estimate: 21.25, indicative: null, nSupporting: 5,
      offerDiscount: 0.15, evidenceSources: [{ marketplace: 'ebay', market: 'UK', evidenceType: 'asking', count: 3, label: 'Listed on eBay UK' }, { marketplace: 'vinted', market: 'UK', count: 2 }],
      evidenceRefreshedAt: '2026-12-10T08:00:00Z',
    }] });
    expect(e).toMatchObject({ market: 'UK', basis: 'listings_offer_adjusted', estimate: 21.25, nSupporting: 5, offerDiscount: 0.15 });
    expect(e.sources).toEqual([{ label: 'Listed on eBay UK', count: 3 }, { label: 'Listed on Vinted UK', count: 2 }]);
  });

  it('single listing: indicative only, never an estimate', () => {
    const [e] = toAskingEstimates({ estimates: [{ market: 'FR', basis: 'asking_indicative', estimate: 99, indicative: 12.5, nSupporting: 1 }] });
    expect(e).toMatchObject({ market: 'FR', currency: 'EUR', basis: 'single_listing', estimate: null, indicative: 12.5 });
  });

  it('drops none, unknown markets and missing figures', () => {
    expect(toAskingEstimates({ estimates: [
      { market: 'UK', basis: 'none' },
      { market: 'DE', basis: 'asking_estimate', estimate: 5 },
      { market: 'UK', basis: 'asking_estimate', estimate: null },
      null,
    ] })).toEqual([]);
    expect(toAskingEstimates(null)).toEqual([]);
  });
});
