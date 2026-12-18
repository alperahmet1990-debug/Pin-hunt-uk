import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { eraseStrokes, MAX_STROKES, parseStrokes, strokesSvg } from "./erase";
import { cropFromSource, parseShape, savedAdminCrop, whiteOutsideOval, withAdminCrop } from "./adminCrop";

const pixel = async (img: Buffer, x: number, y: number) => {
  const { data, info } = await sharp(img).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i], data[i + 1], data[i + 2]];
};
const red = () => sharp({ create: { width: 200, height: 100, channels: 3, background: "#c00" } }).jpeg().toBuffer();
const isWhite = (p: number[]) => p.every((c) => c > 240);
const isRed = (p: number[]) => p[0] > 150 && p[1] < 60 && p[2] < 60;

describe("eraser strokes", () => {
  it("takes a short list of strokes in fractions of the photo, and refuses anything else", () => {
    expect(parseStrokes([{ r: 0.02, points: [[0.1, 0.2], [0.3, 0.4]] }])).toEqual([{ r: 0.02, points: [[0.1, 0.2], [0.3, 0.4]] }]);
    for (const bad of [undefined, [], "x", [{ r: 0.02, points: [] }], [{ r: 0, points: [[0, 0]] }], [{ r: 0.5, points: [[0, 0]] }],
      [{ r: 0.02, points: [[0, "a"]] }], [{ r: 0.02, points: [[5, 0]] }], Array.from({ length: MAX_STROKES + 1 }, () => ({ r: 0.02, points: [[0, 0]] }))]) {
      expect(parseStrokes(bad)).toBeNull();
    }
  });

  it("draws a dot as a circle and a line as a round-ended path, sized on the shorter side", () => {
    const svg = strokesSvg([{ r: 0.1, points: [[0.5, 0.5]] }, { r: 0.05, points: [[0, 0], [1, 1]] }], 200, 100);
    expect(svg).toContain('<circle cx="100" cy="50" r="10" fill="#fff"/>');
    expect(svg).toContain('d="M0 0L200 100"');
    expect(svg).toContain('stroke-width="10"');
  });

  it("paints the strokes white and leaves the rest of the photo alone", async () => {
    const out = await eraseStrokes(await red(), [{ r: 0.1, points: [[0.1, 0.5], [0.3, 0.5]] }]);
    expect(isWhite(await pixel(out, 40, 50))).toBe(true);
    expect(isRed(await pixel(out, 150, 50))).toBe(true);
    expect((await sharp(out).metadata()).format).toBe("jpeg");
  });
});

describe("eraser shapes", () => {
  const box = [[0.25, 0.25], [0.75, 0.25], [0.75, 0.75], [0.25, 0.75], [0.25, 0.25]] as Array<[number, number]>;
  it("keeps fill and outside only on a closed shape", () => {
    expect(parseStrokes([{ r: 0.004, points: box, fill: true, outside: true }])).toEqual([{ r: 0.004, points: box, fill: true, outside: true }]);
    expect(parseStrokes([{ r: 0.004, points: [[0.1, 0.1], [0.2, 0.2]], fill: true, outside: true }])).toEqual([{ r: 0.004, points: [[0.1, 0.1], [0.2, 0.2]] }]);
    expect(parseStrokes([{ r: 0.004, points: box, outside: true }])).toEqual([{ r: 0.004, points: box }]);
  });
  it("whitens inside a shape, or everything outside it, with straight edges", async () => {
    const inside = await eraseStrokes(await red(), [{ r: 0.004, points: box, fill: true }]);
    expect(isWhite(await pixel(inside, 100, 50))).toBe(true);
    expect(isRed(await pixel(inside, 20, 10))).toBe(true);
    const outside = await eraseStrokes(await red(), [{ r: 0.004, points: box, fill: true, outside: true }]);
    expect(isRed(await pixel(outside, 100, 50))).toBe(true);
    expect(isRed(await pixel(outside, 53, 28))).toBe(true);
    expect(isWhite(await pixel(outside, 20, 10))).toBe(true);
    expect(isWhite(await pixel(outside, 46, 50))).toBe(true);
  });
});

describe("oval crop", () => {
  it("reads the shape: box when left out, oval, nothing else", () => {
    expect(parseShape(undefined)).toBe("box");
    expect(parseShape("box")).toBe("box");
    expect(parseShape("oval")).toBe("oval");
    expect(parseShape("star")).toBeUndefined();
  });

  it("whites out the corners outside the oval and keeps the middle", async () => {
    const out = await whiteOutsideOval(await red());
    expect(isWhite(await pixel(out, 2, 2))).toBe(true);
    expect(isWhite(await pixel(out, 197, 97))).toBe(true);
    expect(isRed(await pixel(out, 100, 50))).toBe(true);
    // The oval touches the middle of each side.
    expect(isRed(await pixel(out, 100, 3))).toBe(true);
    expect(isRed(await pixel(out, 3, 50))).toBe(true);
  });

  it("cuts the box, then the oval, from the first upload; the shape is saved with the crop", async () => {
    const src = await sharp({ create: { width: 400, height: 400, channels: 3, background: "#c00" } }).jpeg().toBuffer();
    const out = await cropFromSource(src, [0.25, 0.25, 0.75, 0.75], 0, "oval");
    expect((await sharp(out).metadata()).width).toBe(200);
    expect(isWhite(await pixel(out, 2, 2))).toBe(true);
    const d = withAdminCrop({}, [0.25, 0.25, 0.75, 0.75], "a", "t", 0, "oval");
    expect(savedAdminCrop(d)).toMatchObject({ shape: "oval" });
    expect(savedAdminCrop(withAdminCrop({}, [0.25, 0.25, 0.75, 0.75], "a", "t"))).not.toHaveProperty("shape");
  });
});
