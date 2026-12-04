/**
 * Admin listing links (Bulk Image Matcher): only https URLs on eBay or Pin & Pop
 * may be opened. Anything else (javascript:, data:, http:, other hosts) is refused.
 */
const EBAY_TLDS = ['com', 'co.uk', 'ie', 'fr', 'de', 'es', 'it', 'ca', 'com.au'];
const EBAY_HOST = new RegExp(`^(?:[a-z0-9-]+\\.)*ebay\\.(?:${EBAY_TLDS.map((t) => t.replace('.', '\\.')).join('|')})$`);

export function isSafeListingUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  return EBAY_HOST.test(host) || host === 'pinandpop.com' || host.endsWith('.pinandpop.com');
}
