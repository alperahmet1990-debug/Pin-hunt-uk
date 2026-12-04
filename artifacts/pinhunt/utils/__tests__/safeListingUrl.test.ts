import { isSafeListingUrl } from '../safeListingUrl';

describe('isSafeListingUrl', () => {
  it.each([
    'https://www.ebay.co.uk/itm/123456',
    'https://ebay.com/itm/1',
    'https://www.ebay.fr/itm/1',
    'https://pinandpop.com/pins/abc',
    'https://www.pinandpop.com/pins/abc',
  ])('allows %s', (u) => expect(isSafeListingUrl(u)).toBe(true));

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,<script>1</script>',
    'http://www.ebay.co.uk/itm/1',
    'https://evil.com/ebay.com',
    'https://ebay.com.evil.com/itm/1',
    'https://notebay.com/itm/1',
    'https://pinandpop.com.evil.com/',
    'https://evilpinandpop.com/',
    'https://user:pw@www.ebay.com/itm/1',
    'not a url',
    '',
  ])('refuses %s', (u) => expect(isSafeListingUrl(u)).toBe(false));

  it('refuses non-strings', () => {
    expect(isSafeListingUrl(null)).toBe(false);
    expect(isSafeListingUrl(undefined)).toBe(false);
  });
});
