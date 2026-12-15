import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { KEEP_SIZE, keepMaskSvg, keepPainted, NothingKeptError, parseKeepStrokes } from "./keep";

const pixel = async (img: Buffer, x: number, y: number) => {
  const { data, info } = await sharp(img).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i], data[i + 1], data[i + 2]];
};

// A black card (the whole photo) with a red pin in the middle (0.4…0.6).
async function blackCardWithPin(): Promise<Buffer> {
  const pin = await sharp({ create: { width: 80, height: 80, channels: 3, background: "#c00" } }).png().toBuffer();
  return sharp({ create: { width: 400, height: 400, channels: 3, background: "#000" } })
    .composite([{ input: pin, left: 160, top: 160 }]).jpeg({ quality: 95 }).toBuffer();
}

describe("keep brush", () => {
  it("parses strokes with fill and cut, and refuses what the eraser refuses", () => {
    expect(parseKeepStrokes([{ r: 0.02, points: [[0.1, 0.1]], fill: true, cut: "yes" }]))
      .toEqual([{ r: 0.02, points: [[0.1, 0.1]], fill: true }]);
    expect(parseKeepStrokes([{ r: 0.02, points: [[0.1, 0.1]], cut: true }])).toEqual([{ r: 0.02, points: [[0.1, 0.1]], cut: true }]);
    expect(parseKeepStrokes([])).toBeNull();
    expect(parseKeepStrokes([{ r: 9, points: [[0, 0]] }])).toBeNull();
  });

  it("draws kept strokes white and cut strokes black on a black mask, filling outlines", () => {
    const svg = keepMaskSvg([
      { r: 0.01, points: [[0, 0], [1, 0], [1, 1]], fill: true },
      { r: 0.05, points: [[0.5, 0.5]], cut: true },
    ], 100, 200);
    expect(svg).toContain('<rect width="100" height="200" fill="#000"/>');
    expect(svg).toContain('<path d="M0 0L100 0L100 200Z" fill="#fff"/>');
    expect(svg).toContain('stroke="#fff" stroke-width="2"');
    expect(svg).toContain('<circle cx="50" cy="100" r="5" fill="#000"/>');
  });

  it("keeps the painted pin as photographed, whites the black card, and frames it like Pixian", async () => {
    // Drawn round the pin, a little outside it, and filled.
    const outline = [[0.38, 0.38], [0.62, 0.38], [0.62, 0.62], [0.38, 0.62], [0.38, 0.38]];
    const out = await keepPainted(await blackCardWithPin(), [{ r: 0.003, points: outline as Array<[number, number]>, fill: true }]);
    const meta = await sharp(out).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([KEEP_SIZE, KEEP_SIZE, "jpeg"]);
    const [r, g, b] = await pixel(out, 600, 600);
    expect(r).toBeGreaterThan(150); expect(g).toBeLessThan(60); expect(b).toBeLessThan(60);
    expect((await pixel(out, 20, 20)).every((c) => c > 240)).toBe(true);
    // The black card left inside the outline stays (it was painted), at the edge of the framed area.
    expect((await pixel(out, 160, 600)).every((c) => c < 60)).toBe(true);
  });

  it("a cut stroke takes back what was painted; nothing kept is refused", async () => {
    const photo = await blackCardWithPin();
    const out = await keepPainted(photo, [
      { r: 0.1, points: [[0.5, 0.5]] },
      { r: 0.04, points: [[0.5, 0.5]], cut: true },
    ]);
    expect((await pixel(out, 600, 600)).every((c) => c > 240)).toBe(true);
    await expect(keepPainted(photo, [{ r: 0.1, points: [[0.5, 0.5]] }, { r: 0.2, points: [[0.5, 0.5]], cut: true }]))
      .rejects.toBeInstanceOf(NothingKeptError);
  });
});
