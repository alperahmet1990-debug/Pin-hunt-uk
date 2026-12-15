import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { addBack, alignToCleaned, AlignError, photoBehind } from "./addBack";

const pixel = async (img: Buffer, x: number, y: number) => {
  const { data, info } = await sharp(img).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i], data[i + 1], data[i + 2]];
};

/**
 * A pin on a black card: a yellow disc, a blue face, and a black hat on top
 * (black on black, as Pixian loses it). The pin is at (180, 120)–(420, 420) on a 600×500 photo.
 */
async function photoWithPin(): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="500">
    <rect width="600" height="500" fill="#000"/>
    <circle cx="300" cy="300" r="120" fill="#f0e040"/>
    <rect x="230" y="230" width="140" height="120" rx="30" fill="#3070c0"/>
    <circle cx="270" cy="280" r="14" fill="#fff"/><circle cx="330" cy="280" r="14" fill="#fff"/>
    <path d="M200 260 L240 120 L300 200 L360 120 L400 260 Z" fill="#111" stroke="#c9a040" stroke-width="4"/>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 95 }).toBuffer();
}

/** What Pixian does to it, minus the hat: cut to the pin, 12% margin, 1200×1200 on white. */
async function pixianLike(photo: Buffer): Promise<Buffer> {
  // The disc and face only (the hat is lost: black on black), cut to them.
  const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="500">
    <rect width="600" height="500" fill="#000"/><circle cx="300" cy="300" r="120" fill="#fff"/></svg>`);
  const m = await sharp(mask).greyscale().raw().toBuffer();
  const { data } = await sharp(photo).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = Buffer.alloc(600 * 500 * 3);
  for (let i = 0; i < 600 * 500; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = m[i] > 128 ? data[i * 3 + c] : 255;
  const cut = await sharp(out, { raw: { width: 600, height: 500, channels: 3 } })
    .extract({ left: 180, top: 180, width: 240, height: 240 }).resize(912, 912).png().toBuffer();
  return sharp(cut).extend({ left: 144, right: 144, top: 144, bottom: 144, background: "#ffffff" }).jpeg({ quality: 92 }).toBuffer();
}

describe("add back", () => {
  it("lines the photo up with Pixian's clean-up (scale and offset)", async () => {
    const photo = await photoWithPin();
    const al = await alignToCleaned(photo, await pixianLike(photo));
    // 240 px of photo became 912 px: a = 3.8; (180, 180) went to (144, 144).
    expect(al.a).toBeGreaterThan(3.8 * 0.97);
    expect(al.a).toBeLessThan(3.8 * 1.03);
    expect(Math.abs(al.bx - (144 - 3.8 * 180))).toBeLessThan(25);
    expect(Math.abs(al.by - (144 - 3.8 * 180))).toBeLessThan(25);
    expect(al.score).toBeGreaterThan(0.8);
  }, 30_000);

  it("paints the hat back from the photo, and Remove makes white; the rest stays as cleaned", async () => {
    const photo = await photoWithPin();
    const cleaned = await pixianLike(photo);
    const al = await alignToCleaned(photo, cleaned);
    // A point of the hat outside the disc, (248, 152) on the photo: on the clean-up, a × p + b.
    const hx = Math.round(al.a * 248 + al.bx), hy = Math.round(al.a * 152 + al.by);
    expect((await pixel(cleaned, hx, hy)).every((c) => c > 240)).toBe(true);
    const out = await addBack(cleaned, photo, al, [
      { r: 0.012, points: [[hx / 1200, hy / 1200]] },
      { r: 0.02, points: [[600 / 1200, 600 / 1200]], cut: true },
    ]);
    expect((await pixel(out, hx, hy)).every((c) => c < 60)).toBe(true); // the black hat is back
    expect((await pixel(out, 600, 600)).every((c) => c > 240)).toBe(true); // removed
    const [r, g, b] = await pixel(out, 600, 1000); // the yellow disc, as cleaned
    expect(r).toBeGreaterThan(200); expect(g).toBeGreaterThan(180); expect(b).toBeLessThan(120);
    expect((await sharp(out).metadata()).width).toBe(1200);
  }, 30_000);

  it("draws the lined-up photo behind the clean-up, and refuses an empty clean-up", async () => {
    const photo = await photoWithPin();
    const al = await alignToCleaned(photo, await pixianLike(photo));
    const behind = await photoBehind(photo, al, 1200, 1200);
    const hx = Math.round(al.a * 248 + al.bx), hy = Math.round(al.a * 152 + al.by);
    expect((await pixel(behind, hx, hy)).every((c) => c < 60)).toBe(true);
    const white = await sharp({ create: { width: 1200, height: 1200, channels: 3, background: "#fff" } }).jpeg().toBuffer();
    await expect(alignToCleaned(photo, white)).rejects.toBeInstanceOf(AlignError);
  }, 30_000);
});
