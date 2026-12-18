/**
 * Eraser for a cleaned bulk photo (Admin → eBay Seller Photos → Erase).
 *
 * The admin paints over what the clean-up left behind (a backing card's edge,
 * a stand, a price sticker) and those strokes are painted white on the
 * cleaned photo, which is a JPEG on white (pipeline.ts). The result is stored
 * as a new cleaned file; the item goes back to "cleaned", so a live photo
 * stays on its pin until "Publish new crop". No Pixian call.
 *
 * Strokes come as fractions of the photo, so they don't depend on the size it
 * was shown at: { r, points: [[x, y], ...] }, r being the brush radius as a
 * fraction of the photo's shorter side. A shape (square, circle…) comes as a
 * closed outline with `fill: true`, whitening its inside; with `outside: true`
 * too, everything outside it turns white instead, for clean edges round a pin.
 */
import sharp from "sharp";

export interface EraseStroke { r: number; points: Array<[number, number]>; fill?: boolean; outside?: boolean }

export const MAX_STROKES = 300;
export const MAX_POINTS = 20_000;
const MIN_R = 0.002;
const MAX_R = 0.25;

/** The strokes from the request, or null when they aren't a short list of sensible strokes. */
export function parseStrokes(v: unknown): EraseStroke[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_STROKES) return null;
  const out: EraseStroke[] = [];
  let total = 0;
  for (const s of v) {
    const r = Number((s as { r?: unknown })?.r);
    const pts = (s as { points?: unknown })?.points;
    if (!Number.isFinite(r) || r < MIN_R || r > MAX_R || !Array.isArray(pts) || pts.length === 0) return null;
    total += pts.length;
    if (total > MAX_POINTS) return null;
    const points: Array<[number, number]> = [];
    for (const p of pts) {
      if (!Array.isArray(p) || p.length !== 2) return null;
      const [x, y] = p.map(Number);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < -0.1 || x > 1.1 || y < -0.1 || y > 1.1) return null;
      points.push([round(x), round(y)]);
    }
    const fill = (s as { fill?: unknown }).fill === true && points.length >= 3;
    const outside = fill && (s as { outside?: unknown }).outside === true;
    out.push({ r, points, ...(fill ? { fill } : {}), ...(outside ? { outside } : {}) });
  }
  return out;
}

const round = (n: number) => Math.round(n * 10_000) / 10_000;

/** The strokes as white, round-ended lines on a transparent w×h SVG. */
export function strokesSvg(strokes: EraseStroke[], width: number, height: number): string {
  const side = Math.min(width, height);
  const px = (n: number) => Math.round(n * 10) / 10;
  const shapes = strokes.map(({ r, points, fill, outside }) => {
    const w = px(r * 2 * side);
    if (points.length === 1) {
      const [x, y] = points[0];
      return `<circle cx="${px(x * width)}" cy="${px(y * height)}" r="${px(r * side)}" fill="#fff"/>`;
    }
    const d = points.map(([x, y], i) => `${i ? "L" : "M"}${px(x * width)} ${px(y * height)}`).join("");
    if (outside) return `<path d="M0 0H${width}V${height}H0Z${d}Z" fill="#fff" fill-rule="evenodd"/>`;
    if (fill) return `<path d="${d}Z" fill="#fff"/>`;
    return `<path d="${d}" fill="none" stroke="#fff" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${shapes.join("")}</svg>`;
}

/** The cleaned photo with the strokes painted white, as a JPEG. */
export async function eraseStrokes(cleaned: Buffer, strokes: EraseStroke[]): Promise<Buffer> {
  const { width = 0, height = 0 } = await sharp(cleaned).metadata();
  if (!width || !height) throw new Error("The cleaned photo couldn't be read.");
  return sharp(cleaned)
    .flatten({ background: "#ffffff" })
    .composite([{ input: Buffer.from(strokesSvg(strokes, width, height)) }])
    .jpeg({ quality: 92 })
    .toBuffer();
}
