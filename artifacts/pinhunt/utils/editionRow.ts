/**
 * Whether the pin page's "Edition Type" row says anything the "Edition Size"
 * row below it doesn't. Catalogue data often has edition "Open Edition" next
 * to no LE size (the size row already reads "Open Edition"), or "LE 2500"
 * next to a size of 2,500. Those repeats are hidden; any other edition type
 * ("Limited Release", "LE 2000" against a different size, ...) still shows.
 * Display only: the catalogue record is unchanged.
 */
export function editionTypeAddsInfo(edition: string | null | undefined, limitedEditionSize: number | null | undefined): boolean {
  const text = (edition ?? '').trim();
  if (!text) return false;
  const size = limitedEditionSize && limitedEditionSize > 0 ? limitedEditionSize : null;
  if (/^open\s*edition$/i.test(text)) return size !== null;
  const le = text.match(/^(?:le|limited\s+edition)\s*(?:of\s*)?([\d,]+)$/i);
  if (le && size !== null) return Number(le[1].replace(/,/g, '')) !== size;
  return true;
}
