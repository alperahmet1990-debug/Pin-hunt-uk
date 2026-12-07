/**
 * Catalogue "Maker" filter (Browse Catalogue): who made or sold a pin —
 * Disney's own parks and stores, or a licensed maker such as Loungefly.
 *
 * pins.brand can't do this: it is "Disney" on every Pin & Pop pin. The maker
 * is in pins.origin (Pin & Pop's "origin", e.g. "Loungefly", "Walt Disney
 * World") and, for makers Pin & Pop files under "Disney Licensed" (BoxLunch,
 * Pink a la Mode), only in the set name ("BoxLunch - …", "Pink A La Mode
 * (PALM) - …"). A pin matches a maker if its origin is one of `origins` or
 * its set name contains one of `setContains` (case-insensitive). A pin can
 * match more than one maker (a Loungefly pin sold in a BoxLunch set).
 */
export interface CatalogueMaker {
  key: string;
  label: string;
  /** Exact pins.origin values. */
  origins?: string[];
  /** Lower-case text the set name (pins.collection) contains. */
  setContains?: string[];
}

/** Pin & Pop origins that are Disney's own parks, stores and programmes. */
const DISNEY_ORIGINS = [
  'Multiple', // released at several Disney parks/locations
  'Walt Disney World',
  'Disneyland Resort',
  'Disneyland Resort Paris',
  'Disneyland Paris',
  'Hong Kong Disneyland',
  'Shanghai Disney Resort',
  'Tokyo Disneyland Resort',
  'Disney Store',
  'Disney Store US',
  'Disney Store UK',
  'Disney Store Japan',
  'Disney Studio Store Hollywood',
  'Disney Studio Store Hollywood / Soda Fountain',
  'Walt Disney Imagineering',
  'Walt Disney Studios',
  'Disney Employee Center',
  'Theme Park Cast Member Exclusive',
  'Disney Auctions',
  'Disney Cruise Line',
  'Disney Fan Club',
  'Adventures by Disney',
  'Disney Vacation Club',
  'Disney Movie Rewards',
];

export const CATALOGUE_MAKERS: CatalogueMaker[] = [
  { key: 'disney', label: 'Disney (parks & stores)', origins: DISNEY_ORIGINS },
  { key: 'loungefly', label: 'Loungefly', origins: ['Loungefly'], setContains: ['loungefly'] },
  { key: 'boxlunch', label: 'BoxLunch', setContains: ['boxlunch'] },
  { key: 'palm', label: 'PALM (Pink a la Mode)', setContains: ['pink a la mode'] },
  { key: 'figpin', label: 'FiGPiN', origins: ['FiGPiN'], setContains: ['figpin'] },
  { key: 'artland', label: 'Artland / ACME', origins: ['Artland / ACME'] },
];

export function catalogueMaker(key: string | null | undefined): CatalogueMaker | undefined {
  return key ? CATALOGUE_MAKERS.find(m => m.key === key) : undefined;
}

/**
 * The PostgREST `or=(…)` filter for a maker, for `.or(…)`. Undefined for an
 * unknown key (no filter).
 */
export function makerOrFilter(key: string | null | undefined): string | undefined {
  const maker = catalogueMaker(key);
  if (!maker) return undefined;
  const parts: string[] = [];
  if (maker.origins?.length) {
    parts.push(`origin.in.(${maker.origins.map(o => `"${o.replace(/"/g, '\\"')}"`).join(',')})`);
  }
  for (const text of maker.setContains ?? []) parts.push(`collection.ilike.%${text}%`);
  return parts.join(',');
}

/**
 * The same rule on the device (mock mode), from whatever fields the row has.
 * Mock/seed pins carry the maker in brand ("Loungefly"), so brand counts too.
 */
export function matchesMaker(
  key: string | null | undefined,
  pin: { origin?: string; brand?: string; setName?: string },
): boolean {
  const maker = catalogueMaker(key);
  if (!maker) return true;
  if (pin.origin && maker.origins?.includes(pin.origin)) return true;
  if (pin.brand && maker.origins?.includes(pin.brand)) return true;
  const text = `${pin.setName ?? ''} ${pin.brand ?? ''}`.toLowerCase();
  return (maker.setContains ?? []).some(t => text.includes(t));
}
