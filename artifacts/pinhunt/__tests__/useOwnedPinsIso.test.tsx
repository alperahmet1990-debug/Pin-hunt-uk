/**
 * #987 review: "You have X of Y" counts the pins from useOwnedPins, so it
 * must never count ISO (wanted) pins, only owned and For Trade.
 */
import { renderHook } from '@testing-library/react-native';
import { useOwnedPins } from '@/hooks/useOwnedPins';
import { haveBySetName } from '@/utils/catalogueSearchSuggestions';

const pin = (id: string) => ({ id, title: id, collection: 'Hidden Mickey 2020' });
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({
    collection: {
      a: { pinId: 'a', status: 'owned' },
      b: { pinId: 'b', status: 'for_trade' },
      c: { pinId: 'c', status: 'wanted' },
    },
  }),
}));
jest.mock('@/context/PinCatalogueContext', () => ({
  usePinCatalogue: () => ({ pins: [pin('a'), pin('b'), pin('c')], ensurePins: jest.fn() }),
}));

it('counts owned and For Trade pins in a set, never ISO', async () => {
  const { result } = await renderHook(() => useOwnedPins());
  expect(result.current.pins.map(o => o.status).sort()).toEqual(['for_trade', 'owned']);
  expect(haveBySetName(result.current.pins.map(o => o.pin)).get('Hidden Mickey 2020')).toBe(2);
});
