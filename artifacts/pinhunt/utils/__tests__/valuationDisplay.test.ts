import {
  askingConfidenceText,
  communityConfidenceText,
  compareTrade,
  coverageLine,
  formatEstimate,
  formatExact,
  indicativeLine,
  marketOfCurrency,
  normaliseBasis,
  NOT_ENOUGH_TO_COMPARE,
  offerNote,
  roundedTotal,
  roundEstimate,
  soldConfidenceText,
  sourceLabel,
  summariseValues,
  totalAmount,
  totalLine,
  type ValuedPin,
} from '../valuationDisplay';
import { setFormatMarket } from '../format';

beforeEach(() => setFormatMarket('UK'));

describe('rounding policy (mirrors api-server services/market/rounding.ts)', () => {
  it('rounds the maintainer examples', () => {
    const cases: Array<[number, number]> = [[7.4, 7], [23, 25], [147, 150], [512, 500], [0.3, 1]];
    for (const [v, r] of cases) expect(roundEstimate(v)).toBe(r);
  });

  it('rounds the server examples: <20 → 1, <100 → 5, <500 → 10, else 25', () => {
    const cases: Array<[number, number]> = [[8.49, 8], [17.95, 18], [29.75, 30], [38.5, 40], [73.2, 75], [127.42, 130], [246.8, 250], [1237.5, 1250]];
    for (const [v, r] of cases) expect(roundEstimate(v)).toBe(r);
  });

  it('band edges', () => {
    expect(roundEstimate(19.4)).toBe(19);
    expect(roundEstimate(19.6)).toBe(20);
    expect(roundEstimate(20)).toBe(20);
    expect(roundEstimate(99)).toBe(100);
    expect(roundEstimate(100)).toBe(100);
    expect(roundEstimate(499)).toBe(500);
    expect(roundEstimate(500)).toBe(500);
    expect(roundEstimate(512.5)).toBe(525);
  });

  it('never shows a positive value as 0 and rejects nothing-values', () => {
    expect(roundEstimate(0.01)).toBe(1);
    expect(formatEstimate(0.3, 'GBP')).toBe('under £1');
    expect(roundEstimate(0)).toBeNull();
    expect(roundEstimate(-3)).toBeNull();
    expect(roundEstimate(NaN)).toBeNull();
    expect(roundEstimate(null)).toBeNull();
    expect(formatEstimate(undefined, 'GBP')).toBeNull();
  });

  it('formats estimates with "~" in their own currency, never converted', () => {
    expect(formatEstimate(7.4, 'GBP')).toBe('~£7');
    expect(formatEstimate(23, 'GBP')).toBe('~£25');
    expect(formatEstimate(147, 'USD')).toBe('~$150');
    expect(formatEstimate(512, 'EUR')).toBe('~€500');
    expect(formatEstimate(1237.5, 'GBP')).toBe('~£1,250');
  });

  it('exact figures (listing, purchase, personal) are never rounded', () => {
    expect(formatExact(12.5, 'GBP')).toBe('£12.50');
    expect(formatExact(147, 'GBP')).toBe('£147');
    expect(indicativeLine(1, 12.5, 'GBP')).toBe('1 listing at £12.50 (asking)');
    expect(indicativeLine(2, 17.49, 'GBP')).toBe('2 listings around £17.49 (asking)');
  });

  it('totals add unrounded values and round once', () => {
    // Rounded one by one: 8 + 8 + 8 = 24. Summed first: 25.5 → 25.
    expect(roundedTotal([8.5, 8.5, 8.5])).toBe(25);
    expect(roundedTotal([null, undefined, 0])).toBeNull();
  });
});

describe('labels', () => {
  it('maps old and new basis names', () => {
    expect(normaliseBasis('asking_estimate')).toBe('listings_offer_adjusted');
    expect(normaliseBasis('listings_offer_adjusted')).toBe('listings_offer_adjusted');
    expect(normaliseBasis('asking_indicative')).toBe('single_listing');
    expect(normaliseBasis('single_listing')).toBe('single_listing');
    expect(normaliseBasis('sold')).toBe('sold');
    expect(normaliseBasis('members')).toBe('members');
    expect(normaliseBasis(undefined)).toBe('none');
    expect(normaliseBasis('listings')).toBe('none');
  });

  it('source labels match the server', () => {
    expect(sourceLabel('ebay', 'UK')).toBe('Listed on eBay UK');
    expect(sourceLabel('vinted', 'FR')).toBe('Listed on Vinted FR');
    expect(sourceLabel('ebay', 'US', 'sold')).toBe('Sold on eBay US');
    expect(sourceLabel('depop', 'UK')).toBe('Listed on Depop UK');
  });

  it('offer note', () => {
    expect(offerNote(0.15)).toBe('−15% offer-adjusted');
    expect(offerNote(null)).toBeNull();
    expect(offerNote(0)).toBeNull();
  });

  it('sold bands and asking labels never share wording', () => {
    const sold = ['high', 'medium', 'low', 'sold_high'].map(soldConfidenceText);
    const asking = [askingConfidenceText('listings_offer_adjusted'), askingConfidenceText('single_listing'), askingConfidenceText('none'), askingConfidenceText('none', 'listings_low')];
    expect(sold).toEqual(['High confidence', 'Medium confidence', 'Low confidence', 'High confidence']);
    expect(asking).toEqual(['Estimate from listings', 'Indicative only', 'Asking range', 'Listings only']);
    for (const a of asking) expect(sold).not.toContain(a);
    expect(soldConfidenceText('insufficient')).toBeNull();
    expect(communityConfidenceText('confident')).toBe('Confident');
    expect(communityConfidenceText(undefined)).toBe('Early');
  });

  it('markets and currencies', () => {
    expect(marketOfCurrency('gbp')).toBe('UK');
    expect(marketOfCurrency('EUR')).toBe('FR');
    expect(marketOfCurrency('CHF')).toBeNull();
  });
});

const gbp = (value: number) => ({ value, currency: 'GBP' });
const usd = (value: number) => ({ value, currency: 'USD' });

describe('summariseValues', () => {
  const pins: ValuedPin[] = [
    { pinhuntId: 'a', qty: 2, sold: gbp(10.4), asking: gbp(9), personal: gbp(12.5) },
    { pinhuntId: 'b', qty: 1, sold: usd(30), community: gbp(15) },
    { pinhuntId: 'c', qty: 1, asking: null },
  ];

  it('totals per kind and currency, copies by qty, never mixed', () => {
    const s = summariseValues(pins);
    expect(s.totalPins).toBe(3);
    expect(s.totalCopies).toBe(4);
    expect(s.totals.map(t => [t.kind, t.currency, t.total, t.pinsValued, t.copiesValued])).toEqual([
      ['sold', 'GBP', 20.8, 1, 2],
      ['sold', 'USD', 30, 1, 1],
      ['asking', 'GBP', 18, 1, 2],
      ['community', 'GBP', 15, 1, 1],
      ['personal', 'GBP', 25, 1, 2],
    ]);
  });

  it('coverage is explicit', () => {
    const s = summariseValues(pins);
    const sold = s.totals[0];
    expect(totalLine(sold, s.totalPins)).toBe('~£20 · 1 of 3 pins valued');
    expect(coverageLine(12, 30)).toBe('12 of 30 pins valued');
    expect(coverageLine(1, 1)).toBe('1 of 1 pin valued');
  });

  it('personal totals stay exact', () => {
    const s = summariseValues([{ pinhuntId: 'a', qty: 3, personal: gbp(12.49) }]);
    expect(totalAmount(s.totals[0])).toBe('£37.47');
  });

  it('a pin listed twice counts once for coverage, copies added', () => {
    const s = summariseValues([{ pinhuntId: 'a', qty: 1, sold: gbp(10) }, { pinhuntId: 'a', qty: 2, sold: gbp(10) }]);
    expect(s.totalPins).toBe(1);
    expect(s.totals[0]).toMatchObject({ total: 30, pinsValued: 1, copiesValued: 3 });
  });

  it('ignores zero, negative and bad qty safely', () => {
    const s = summariseValues([{ pinhuntId: 'a', qty: 0, sold: gbp(0) }, { pinhuntId: 'b', qty: NaN, sold: gbp(-2) }]);
    expect(s.totals).toEqual([]);
    expect(s.totalCopies).toBe(2);
  });
});

describe('compareTrade', () => {
  const side = (pins: ValuedPin[]) => summariseValues(pins, ['sold', 'asking', 'community']);

  it('roughly balanced when both sides are fully valued in the same currency', () => {
    const v = compareTrade(side([{ pinhuntId: 'a', qty: 1, sold: gbp(20) }]), side([{ pinhuntId: 'b', qty: 1, sold: gbp(22) }]), 'GBP');
    expect(v).toMatchObject({ comparable: true, kind: 'sold', balance: 'balanced', line: 'Roughly balanced on sold prices' });
  });

  it('says which side is higher, neutrally', () => {
    const give = side([{ pinhuntId: 'a', qty: 1, asking: gbp(40) }]);
    const get = side([{ pinhuntId: 'b', qty: 1, asking: gbp(20) }]);
    expect(compareTrade(give, get, 'GBP').line).toBe('Your side is higher on asking estimates');
    expect(compareTrade(get, give, 'GBP').line).toBe('Their side is higher on asking estimates');
  });

  it('prefers sold, then asking, then community, using a kind both sides fully cover', () => {
    const give = side([{ pinhuntId: 'a', qty: 1, sold: gbp(20), community: gbp(10) }]);
    const get = side([{ pinhuntId: 'b', qty: 1, community: gbp(30) }]);
    expect(compareTrade(give, get, 'GBP')).toMatchObject({ kind: 'community', balance: 'get_higher' });
  });

  it('not enough values when coverage is partial on either side', () => {
    const give = side([{ pinhuntId: 'a', qty: 1, sold: gbp(20) }, { pinhuntId: 'c', qty: 1 }]);
    const get = side([{ pinhuntId: 'b', qty: 1, sold: gbp(20) }]);
    expect(compareTrade(give, get, 'GBP')).toEqual({ comparable: false, line: NOT_ENOUGH_TO_COMPARE });
  });

  it('never compares across currencies', () => {
    const give = side([{ pinhuntId: 'a', qty: 1, sold: gbp(20) }]);
    const get = side([{ pinhuntId: 'b', qty: 1, sold: usd(20) }]);
    expect(compareTrade(give, get, 'GBP').comparable).toBe(false);
    expect(compareTrade(give, get, 'USD').comparable).toBe(false);
  });

  it('an empty side is not enough', () => {
    expect(compareTrade(side([]), side([{ pinhuntId: 'b', qty: 1, sold: gbp(5) }]), 'GBP').comparable).toBe(false);
  });

  it('never mentions payment', () => {
    const v = compareTrade(side([{ pinhuntId: 'a', qty: 1, sold: gbp(80) }]), side([{ pinhuntId: 'b', qty: 1, sold: gbp(20) }]), 'GBP');
    expect(v.line).not.toMatch(/pay|cash|money|escrow|add/i);
  });
});
