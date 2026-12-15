/**
 * Keep brush for a bulk photo (Admin → eBay Seller Photos → Paint what to keep).
 *
 * The admin paints over the pin on the photo as it was before clean-up (the crop,
 * or the first upload), and everything they didn't paint is made white. It is
 * for pins Pixian over-cleans: a black-haired character on a black backing card
 * loses its hair, because Pixian can't tell the hair from the card. No Pixian
 * call: the painted area is kept exactly as photographed.
 *
 * Strokes are fractions of the photo, as for the eraser (erase.ts), plus:
 * - `fill`: also keep the inside of the stroke, so drawing round the pin keeps all of it;
 * - `cut`: take the stroke away from what is kept (painting over the card by mistake).
 * Strokes apply in order. The result is framed like Pixian's: cropped to what is
 * kept, a 12% margin, 1200×1200 on white (services/pixian.ts), so it sits with the
 * other cleaned photos.
 */
import sharp from "sharp";
import { parseStrokes, type EraseStroke } from "./erase";

export interface KeepStroke extends EraseStroke { fill?: boolean; cut?: boolean }

/** As Pixian's clean-up: result.target_size 1200 1200, result.margin 12%. */
export const KEEP_SIZE = 1200;
export const KEEP_MARGIN = 0.12;

/** The strokes from the request (erase.ts parseStrokes, plus fill and cut), or null. */
export function parseKeepStrokes(v: unknown): KeepStroke[] | null {
  const strokes = parseStrokes(v);
  if (!strokes) return null;
  return strokes.map((s, i) => {
    const raw = (v as Array<{ fill?: unknown; cut?: unknown }>)[i];
    return { ...s, ...(raw?.fill === true ? { fill: true } : {}), ...(raw?.cut === true ? { cut: true } : {}) };
  });
}

/** The strokes as a w×h mask: white is kept, black is not. */
export function keepMaskSvg(strokes: KeepStroke[], width: number, height: number): string {
  const side = Math.min(width, height);
  const px = (n: number) => Math.round(n * 10) / 10;
  const shapes = strokes.map(({ r, points, fill, cut }) => {
    const c = cut ? "#000" : "#fff";
    if (points.length === 1) {
      const [x, y] = points[0];
      return `<circle cx="${px(x * width)}" cy="${px(y * height)}" r="${px(r * side)}" fill="${c}"/>`;
    }
    const d = points.map(([x, y], i) => `${i ? "L" : "M"}${px(x * width)} ${px(y * height)}`).join("");
    const inside = fill && points.length >= 3 ? `<path d="${d}Z" fill="${c}"/>` : "";
    return `${inside}<path d="${d}" fill="none" stroke="${c}" stroke-width="${px(r * 2 * side)}" stroke-linecap="round" stroke-linejoin="round"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`
    + `<rect width="${width}" height="${height}" fill="#000"/>${shapes.join("")}</svg>`;
}

export class NothingKeptError extends Error {
  constructor() { super("Paint over the pin first: nothing is kept."); }
}

/**
 * The photo with everything outside the painted area made white, cropped to the
 * painted area and framed like a Pixian clean-up, as a JPEG.
 */
export async function keepPainted(photo: Buffer, strokes: KeepStroke[]): Promise<Buffer> {
  const { data: src, info } = await sharp(photo).flatten({ background: "#ffffff" }).removeAlpha()
    .raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  if (!width || !height) throw new Error("The photo couldn't be read.");
  // A slight blur softens the edge of the kept area, so it isn't jagged.
  const mask = await sharp(Buffer.from(keepMaskSvg(strokes, width, height)))
    .resize(width, height, { fit: "fill" }).greyscale().blur(0.6).raw().toBuffer();

  let l = width, t = height, r = -1, b = -1;
  const out = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const m = mask[i] / 255;
      if (mask[i] >= 128) { if (x < l) l = x; if (x > r) r = x; if (y < t) t = y; if (y > b) b = y; }
      for (let c = 0; c < 3; c++) out[i * 3 + c] = Math.round(src[i * channels + c] * m + 255 * (1 - m));
    }
  }
  if (r < 0) throw new NothingKeptError();

  const inner = Math.round(KEEP_SIZE * (1 - 2 * KEEP_MARGIN));
  const { data: fitted, info: f } = await sharp(out, { raw: { width, height, channels: 3 } })
    .extract({ left: l, top: t, width: r - l + 1, height: b - t + 1 })
    .resize(inner, inner, { fit: "inside" })
    .png()
    .toBuffer({ resolveWithObject: true });
  const left = Math.floor((KEEP_SIZE - f.width) / 2);
  const top = Math.floor((KEEP_SIZE - f.height) / 2);
  return sharp(fitted)
    .extend({ left, top, right: KEEP_SIZE - f.width - left, bottom: KEEP_SIZE - f.height - top, background: "#ffffff" })
    .jpeg({ quality: 92 })
    .toBuffer();
}
