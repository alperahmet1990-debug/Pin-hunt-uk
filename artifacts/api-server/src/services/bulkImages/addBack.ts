/**
 * "Add back" brush (Admin → eBay Seller Photos → Add back).
 *
 * Pixian sometimes removes part of a pin that looks like the background (a
 * black hat on a black card) while the rest is cleaned well. The admin starts
 * from Pixian's clean-up and paints over what to bring back from the photo it
 * was cleaned from, or what to take away (as the eraser does).
 *
 * Pixian's result is not on the same grid as the photo it was given: it is cut
 * to the pin, given a margin and resized to 1200×1200 (services/pixian.ts). So
 * the photo is first lined up with the clean-up by matching the two pictures
 * (alignToCleaned): a scale and an offset, as Pixian neither turns nor
 * stretches. The lined-up photo then sits behind the clean-up, and strokes
 * reveal it (add) or white it out (cut, "Remove"). No Pixian call.
 */
import sharp from "sharp";
import { keepMaskSvg, type KeepStroke } from "./keep";

/** cleaned = a × photo + (bx, by), in pixels. */
export interface Alignment { a: number; bx: number; by: number; score: number }

/** Below this match score the photo is not taken to be the one that was cleaned. */
export const MIN_ALIGN_SCORE = 0.55;

export class AlignError extends Error {}

interface Gray { data: Float32Array; w: number; h: number }

async function gray(img: Buffer | ReturnType<typeof sharp>, w?: number, h?: number): Promise<Gray> {
  let s = Buffer.isBuffer(img) ? sharp(img) : img;
  s = s.flatten({ background: "#ffffff" }).greyscale();
  if (w && h) s = s.resize(w, h, { fit: "fill" });
  const { data, info } = await s.raw().toBuffer({ resolveWithObject: true });
  const out = new Float32Array(info.width * info.height);
  for (let i = 0; i < out.length; i++) out[i] = data[i * info.channels];
  return { data: out, w: info.width, h: info.height };
}

/** The bounding box of what isn't white on the clean-up, in pixels. */
function contentBox(rgb: Buffer, w: number, h: number, ch: number) {
  let l = w, t = h, r = -1, b = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * ch;
      if (rgb[i] < 236 || rgb[i + 1] < 236 || rgb[i + 2] < 236) {
        if (x < l) l = x; if (x > r) r = x; if (y < t) t = y; if (y > b) b = y;
      }
    }
  }
  return r < 0 ? null : { x: l, y: t, w: r - l + 1, h: b - t + 1 };
}

/** The template: the clean-up's content at tw×th, and which of its pixels are pin (not white). */
async function template(cleaned: Buffer, box: { x: number; y: number; w: number; h: number }, tw: number, th: number) {
  const region = sharp(cleaned).flatten({ background: "#ffffff" }).extract({ left: box.x, top: box.y, width: box.w, height: box.h });
  const g = await gray(region.clone(), tw, th);
  const { data } = await region.resize(tw, th, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const idx: number[] = [];
  for (let i = 0; i < tw * th; i++) {
    if (data[i * 3] < 236 || data[i * 3 + 1] < 236 || data[i * 3 + 2] < 236) idx.push(i);
  }
  let mean = 0;
  for (const i of idx) mean += g.data[i];
  mean /= Math.max(1, idx.length);
  let v = 0;
  const t = new Float32Array(idx.length);
  idx.forEach((i, k) => { t[k] = g.data[i] - mean; v += t[k] * t[k]; });
  // Pixel offsets of the pin pixels within the template, row by row.
  return { idx, t, norm: Math.sqrt(v), tw, th };
}

/** Normalised correlation of the template's pin pixels with the photo at (x, y). */
function ncc(img: Gray, tpl: Awaited<ReturnType<typeof template>>, x: number, y: number): number {
  const { idx, t, norm, tw } = tpl;
  let sum = 0, sum2 = 0, cross = 0;
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k];
    const v = img.data[(y + ((i / tw) | 0)) * img.w + x + (i % tw)];
    sum += v; sum2 += v * v; cross += v * t[k];
  }
  const n = idx.length;
  const varI = sum2 - (sum * sum) / n;
  if (varI <= 1e-6 || norm <= 1e-6) return -1;
  return cross / (Math.sqrt(varI) * norm);
}

interface Hit { score: number; scale: number; x: number; y: number; tw: number }

/**
 * Search the photo, shrunk so the clean-up's content is `side` px on its long
 * side at each tried fraction of the photo, for the best match.
 */
async function search(photo: Buffer, pw: number, ph: number, cleaned: Buffer,
  box: { x: number; y: number; w: number; h: number }, side: number, fractions: number[],
  near?: { x: number; y: number; r: number }): Promise<Hit | null> {
  const long = Math.max(box.w, box.h);
  const tw = Math.max(4, Math.round((side * box.w) / long));
  const th = Math.max(4, Math.round((side * box.h) / long));
  const tpl = await template(cleaned, box, tw, th);
  if (tpl.idx.length < 12) return null;
  const photoLong = Math.max(pw, ph);
  let best: Hit | null = null;
  for (const f of fractions) {
    // The content is f of the photo's long side: shrink the photo so that is `side` px.
    const L = side / f;
    const w = Math.max(tw, Math.round((pw / photoLong) * L));
    const h = Math.max(th, Math.round((ph / photoLong) * L));
    const img = await gray(photo, w, h);
    const k = w / pw; // photo px → search px
    const x0 = near ? Math.max(0, Math.floor(near.x * k - near.r)) : 0;
    const y0 = near ? Math.max(0, Math.floor(near.y * k - near.r)) : 0;
    const x1 = near ? Math.min(w - tw, Math.ceil(near.x * k + near.r)) : w - tw;
    const y1 = near ? Math.min(h - th, Math.ceil(near.y * k + near.r)) : h - th;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const s = ncc(img, tpl, x, y);
        if (!best || s > best.score) best = { score: s, scale: k, x, y, tw };
      }
    }
  }
  return best;
}

/** Line the photo that was cleaned up with Pixian's result: cleaned = a × photo + b. */
export async function alignToCleaned(photoIn: Buffer, cleaned: Buffer): Promise<Alignment> {
  const pm = await sharp(photoIn).metadata();
  if (!pm.width || !pm.height) throw new AlignError("The photo couldn't be read.");
  // Searched on a copy at most 1024 px (quick to resize again and again); the answer is scaled back.
  const k0 = Math.min(1, 1024 / Math.max(pm.width, pm.height));
  const pw = Math.max(1, Math.round(pm.width * k0)), ph = Math.max(1, Math.round(pm.height * k0));
  const photo = await sharp(photoIn).flatten({ background: "#ffffff" }).resize(pw, ph, { fit: "fill" }).greyscale().png().toBuffer();
  const { data, info } = await sharp(cleaned).flatten({ background: "#ffffff" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const box = contentBox(data, info.width, info.height, info.channels);
  if (!box || box.w < 8 || box.h < 8) throw new AlignError("The clean-up is empty, so there is nothing to line up.");
  const cleanedFlat = await sharp(cleaned).flatten({ background: "#ffffff" }).png().toBuffer();

  // Coarse: the content at 32 px, as 10%–100% of the photo's long side.
  const coarse: number[] = [];
  for (let f = 0.1; f <= 1.0001; f *= 1.06) coarse.push(f);
  const first = await search(photo, pw, ph, cleanedFlat, box, 32, coarse);
  if (!first) throw new AlignError("The clean-up has too little in it to line up.");
  // Where that is on the photo, and how big.
  const long = Math.max(box.w, box.h);
  let at = { x: first.x / first.scale, y: first.y / first.scale, f: 32 / first.scale / Math.max(pw, ph) };
  let hit = first;
  // Finer: 96 px, then 192 px, near the coarse match, with scales close to it.
  for (const [side, spread, r] of [[96, 0.06, 4], [192, 0.02, 3]] as const) {
    const fr: number[] = [];
    for (let d = -spread; d <= spread + 1e-9; d += spread / 6) fr.push(at.f * (1 + d));
    const next = await search(photo, pw, ph, cleanedFlat, box, side, fr, { x: at.x, y: at.y, r: r + side * spread });
    if (!next) break;
    hit = next;
    at = { x: next.x / next.scale, y: next.y / next.scale, f: side / next.scale / Math.max(pw, ph) };
  }
  // The content's long side is `long` px on the clean-up and f × photo long side on the photo.
  const a = long / (at.f * Math.max(pw, ph));
  // Back to the full-size photo: photo px × k0 = searched px.
  return { a: a * k0, bx: box.x - a * at.x, by: box.y - a * at.y, score: hit.score };
}

/** The photo drawn onto the clean-up's grid (white where it doesn't reach), as raw RGB. */
export async function photoOnCleanedGrid(photo: Buffer, al: Alignment, w: number, h: number): Promise<Buffer> {
  const pm = await sharp(photo).metadata();
  const sw = Math.max(1, Math.round((pm.width ?? 0) * al.a));
  const sh = Math.max(1, Math.round((pm.height ?? 0) * al.a));
  const scaled = await sharp(photo).flatten({ background: "#ffffff" }).resize(sw, sh, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const out = Buffer.alloc(w * h * 3, 255);
  const ox = Math.round(al.bx), oy = Math.round(al.by);
  for (let y = Math.max(0, oy); y < Math.min(h, oy + sh); y++) {
    const sy = y - oy;
    const x0 = Math.max(0, ox), x1 = Math.min(w, ox + sw);
    if (x1 <= x0) continue;
    scaled.copy(out, (y * w + x0) * 3, (sy * sw + (x0 - ox)) * 3, (sy * sw + (x1 - ox)) * 3);
  }
  return out;
}

/** The photo on the clean-up's grid as a JPEG, for the editor to show behind the clean-up. */
export async function photoBehind(photo: Buffer, al: Alignment, w: number, h: number): Promise<Buffer> {
  const raw = await photoOnCleanedGrid(photo, al, w, h);
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 88 }).toBuffer();
}

/**
 * The clean-up with the strokes applied in order: add strokes bring the lined-up
 * photo back, cut strokes ("Remove") make it white; the rest stays as cleaned.
 */
export async function addBack(cleaned: Buffer, photo: Buffer, al: Alignment, strokes: KeepStroke[]): Promise<Buffer> {
  const { data: base, info } = await sharp(cleaned).flatten({ background: "#ffffff" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h } = info;
  const behind = await photoOnCleanedGrid(photo, al, w, h);
  // Mid-grey: as cleaned; white: the photo; black: white. A slight blur softens the edges.
  const svg = keepMaskSvg(strokes, w, h).replace(`fill="#000"/>`, `fill="#808080"/>`);
  const mask = await sharp(Buffer.from(svg)).resize(w, h, { fit: "fill" }).greyscale().blur(0.6).raw().toBuffer();
  const out = Buffer.alloc(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    const m = mask[i];
    for (let c = 0; c < 3; c++) {
      const v = base[i * 3 + c];
      out[i * 3 + c] = m >= 128
        ? Math.round(v + (behind[i * 3 + c] - v) * ((m - 128) / 127))
        : Math.round(v + (255 - v) * ((128 - m) / 128));
    }
  }
  return sharp(out, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 92 }).toBuffer();
}
