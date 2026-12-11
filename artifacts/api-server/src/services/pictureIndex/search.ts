/**
 * Picture index — searching it: the catalogue pins whose reference pictures
 * look most like a crop. One embedding call per crop (≈ $0.0001).
 */
import { nearestPins } from "./store";
import { embedImage } from "./vertex";

/**
 * Pinhunt ids, closest first. Throws on failure (callers fall back to text
 * search). `onRows`, if given, also gets the ids with their distances (scan
 * diagnostics); the result is the same either way.
 */
export async function lookalikePins(
  crop: Buffer,
  count = 30,
  onRows?: (rows: Array<{ pinhuntId: string; distance: number }>) => void,
): Promise<string[]> {
  const embedding = await embedImage(crop, { timeoutMs: 10_000 });
  const rows = await nearestPins(embedding, count);
  onRows?.(rows);
  return rows.map((r) => r.pinhuntId);
}
