import {
  fromLegacy,
  holdingOf,
  holdingSummary,
  keptCopies,
  legacyQuantityOf,
  legacyStatusOf,
  normaliseHolding,
  sameHolding,
  type Holding,
} from '../holding';

const H = (owned: number, forTrade: number, iso: boolean, isoNote: string | null = null): Holding =>
  ({ owned, forTrade, iso, isoNote });

/**
 * The legacy adapter table from docs/design/per-copy-inventory.md ("RPCs").
 * The same rows are checked against the SQL trigger in
 * supabase/verify/119_verify.mjs; both must agree.
 */
describe('fromLegacy mirrors the server adapter (#1098)', () => {
  it.each<[string, Holding | null, string, number, Holding | null]>([
    ['none → no row', H(3, 1, false), 'none', 1, null],
    ['wanted, any row → ISO only', H(2, 0, false), 'wanted', 1, H(0, 0, true)],
    ['owned q, no row → q kept', null, 'owned', 2, H(2, 0, false)],
    ['owned q on copies → q kept, ISO kept', H(2, 0, true, 'upgrade'), 'owned', 3, H(3, 0, true, 'upgrade')],
    ['owned q on ISO only → got it, ISO off', H(0, 0, true, 'x'), 'owned', 1, H(1, 0, false)],
    ['owned q on all For Trade → all kept', H(3, 3, false), 'owned', 3, H(3, 0, false)],
    ['for_trade q, no row → all for trade', null, 'for_trade', 3, H(3, 3, false)],
    ['for_trade q on ISO only → all for trade, ISO off', H(0, 0, true), 'for_trade', 2, H(2, 2, false)],
    ['for_trade q on Owned + ISO → all for trade, ISO off', H(3, 0, true, 'u'), 'for_trade', 3, H(3, 3, false)],
    ['for_trade q on f = t → t = f = q', H(3, 3, false), 'for_trade', 2, H(2, 2, false)],
    ['for_trade q on a split → kept copies move first', H(3, 1, false), 'for_trade', 2, H(2, 1, false)],
    ['for_trade 1 on a split → the For Trade copy stays', H(3, 1, false), 'for_trade', 1, H(1, 1, false)],
    ['quantity clamped at 999', null, 'owned', 5000, H(999, 0, false)],
  ])('%s', (_name, existing, status, q, expected) => {
    const got = fromLegacy(existing, status, q);
    if (expected === null) expect(got).toBeNull();
    else expect(sameHolding(got, expected)).toBe(true);
  });

  it('refuses traded and unknown statuses', () => {
    expect(() => fromLegacy(null, 'traded', 1)).toThrow();
    expect(() => fromLegacy(null, 'nonsense', 1)).toThrow();
  });
});

describe('derived legacy fields match the server trigger', () => {
  it.each<[Holding, string, number]>([
    [H(3, 1, false), 'for_trade', 3],
    [H(3, 0, true), 'owned', 3],
    [H(0, 0, true), 'wanted', 1],
    [H(1, 0, false), 'owned', 1],
  ])('%j → %s x%d', (h, status, quantity) => {
    expect(legacyStatusOf(h)).toBe(status);
    expect(legacyQuantityOf(h)).toBe(quantity);
  });
  it('empty holding is none', () => expect(legacyStatusOf(H(0, 0, false))).toBe('none'));
});

describe('normaliseHolding enforces the server CHECKs', () => {
  it('clamps copies and For Trade, drops ISO with For Trade copies, trims the note', () => {
    expect(normaliseHolding({ owned: -2, forTrade: 5, iso: false })).toEqual(H(0, 0, false));
    expect(normaliseHolding({ owned: 2, forTrade: 5, iso: false })).toEqual(H(2, 2, false));
    expect(normaliseHolding({ owned: 2, forTrade: 1, iso: true, isoNote: 'x' })).toEqual(H(2, 1, false));
    expect(normaliseHolding({ owned: 1, forTrade: 0, iso: true, isoNote: `  ${'n'.repeat(70)} ` }).isoNote).toHaveLength(60);
    expect(normaliseHolding({ owned: 1, forTrade: 0, iso: false, isoNote: 'x' }).isoNote).toBeNull();
    expect(normaliseHolding({ owned: 1.7, forTrade: 0, iso: false }).owned).toBe(1);
  });
});

describe('holdingOf reads entries of any age', () => {
  it('uses the holding fields when present', () => {
    expect(holdingOf({ status: 'owned', quantity: 3, owned: 3, forTrade: 0, iso: true })).toEqual(H(3, 0, true));
  });
  it('falls back to a legacy status/quantity entry', () => {
    expect(holdingOf({ status: 'for_trade', quantity: 2 })).toEqual(H(2, 2, false));
    expect(holdingOf({ status: 'wanted', quantity: 1 })).toEqual(H(0, 0, true));
    expect(holdingOf({ status: 'owned' })).toEqual(H(1, 0, false));
  });
  it('returns null for nothing held or a bad status', () => {
    expect(holdingOf(undefined)).toBeNull();
    expect(holdingOf({ status: 'none' })).toBeNull();
    expect(holdingOf({ status: 'traded', quantity: 1 })).toBeNull();
    expect(holdingOf({ status: 'owned', owned: 0, forTrade: 0, iso: false })).toBeNull();
  });
});

describe('kept copies and summary', () => {
  it('kept = owned − for trade', () => {
    expect(keptCopies(H(3, 1, false))).toBe(2);
    expect(keptCopies(null)).toBe(0);
  });
  it('summarises a holding', () => {
    expect(holdingSummary(H(3, 1, false))).toEqual(['You own 3', '1 for trade']);
    expect(holdingSummary(H(1, 0, true))).toEqual(['You own 1', 'on your ISO']);
    expect(holdingSummary(H(0, 0, true))).toEqual(['On your ISO']);
    expect(holdingSummary(null)).toEqual([]);
  });
});
