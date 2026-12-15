/**
 * Bulk Image Matcher — the admin's crop box, edited like a board scan's box.
 *
 * The crop editor (components/admin/BulkCropModal.tsx) always shows the
 * FIRST upload ({batch}/{item}/original.jpg, never overwritten) with the
 * current crop drawn on it, so a crop that was too tight can be widened
 * again. The box is kept in description.adminCrop (fractions of that first
 * upload) and the cut-out becomes the photo that is cleaned and published
 * (a "cropped-<ms>.jpg" original_path, as before: pipeline.ts uses it as-is).
 *
 * Cropping goes through boardScan/quality.ts cropBox, which takes its turn in
 * the server-wide decode queue (the 512 MB limit, 8–9 Dec 2026).
 */
import sharp from "sharp";
import { cropBox, type Box } from "../boardScan/quality";
import type { PinBox } from "./match";
import { isManualCrop } from "./pipeline";

export interface AdminCrop {
  /**
   * [left, top, right, bottom] as fractions of the first upload, after it is
   * turned by `rotate` (sharp's rotate: about the centre, the canvas grown to fit).
   */
  box: PinBox;
  /** Degrees clockwise the first upload is turned before the box is cut (0: not turned). */
  rotate?: number;
  /** "oval": everything outside the oval that fits the box is made white before clean-up. Absent: the box. */
  shape?: CropShape;
  by: string | null;
  at: string;
}

export type CropShape = "box" | "oval";

/** The crop shape from the request: "box" when left out, undefined for anything else. */
export function parseShape(v: unknown): CropShape | undefined {
  if (v === undefined || v === null || v === "" || v === "box") return "box";
  return v === "oval" ? "oval" : undefined;
}

/** Largest side kept for a crop: bulk uploads are stored at most 2400 px, so nothing is lost. */
export const ADMIN_CROP_MAX_SIDE = 2400;

/** The first upload: every bulk item's photo starts at this path and it is never replaced. */
export function sourcePathFor(item: { id: string; batch_id: string }): string {
  return `${item.batch_id}/${item.id}/original.jpg`;
}

function asPinBox(v: unknown): PinBox | null {
  if (!Array.isArray(v) || v.length !== 4 || !v.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  return v as PinBox;
}

/** The admin's saved crop, if any. */
export function savedAdminCrop(description: unknown): AdminCrop | null {
  const c = (description as { adminCrop?: { box?: unknown; by?: unknown; at?: unknown } } | null | undefined)?.adminCrop;
  const box = asPinBox(c?.box);
  if (!box) return null;
  const rotate = parseRotate((c as { rotate?: unknown }).rotate) ?? 0;
  const shape = parseShape((c as { shape?: unknown }).shape);
  return {
    box, by: typeof c?.by === "string" ? c.by : null, at: typeof c?.at === "string" ? c.at : "",
    ...(rotate ? { rotate } : {}), ...(shape === "oval" ? { shape } : {}),
  };
}

/**
 * A turn in degrees from the request: a finite number, kept within -180…180
 * and rounded to a tenth of a degree. 0 for none; undefined for nonsense.
 */
export function parseRotate(v: unknown): number | undefined {
  if (v === undefined || v === null || v === "") return 0;
  const n = Number(v);
  if (!Number.isFinite(n)) return undefined;
  let d = ((n % 360) + 360) % 360;
  if (d > 180) d -= 360;
  const r = Math.round(d * 10) / 10;
  return r === 0 || Object.is(r, -0) ? 0 : r;
}

/**
 * The box the editor starts from, on the first upload: the admin's saved
 * crop; else the pin box the describe step found (only while the photo
 * hasn't been cropped: after a crop, a new describe box is on the crop);
 * else null (the whole photo).
 */
export function startingBox(item: { original_path: string; description?: unknown }): PinBox | null {
  const saved = savedAdminCrop(item.description);
  if (saved) return saved.box;
  if (isManualCrop(item.original_path)) return null;
  return asPinBox((item.description as { box?: unknown } | null | undefined)?.box);
}

/** Within ~half a pixel of a 1000 px photo: dragging and letting go in the same place is "no change". */
export function sameCropBox(a: PinBox | null, b: PinBox | null): boolean {
  if (!a || !b) return false;
  return a.every((v, i) => Math.abs(v - b[i]) < 5e-4);
}

/** The description with the new crop recorded (everything else kept). */
export function withAdminCrop(
  description: unknown, box: PinBox, by: string | null, at: string, rotate = 0, shape: CropShape = "box",
): Record<string, unknown> {
  const base = description && typeof description === "object" ? (description as Record<string, unknown>) : {};
  return { ...base, adminCrop: { box, by, at, ...(rotate ? { rotate } : {}), ...(shape === "oval" ? { shape } : {}) } satisfies AdminCrop };
}

/**
 * Cut the box out of the first upload (no padding: the admin drew it), as a JPEG.
 * With `rotate`, the upload is turned first (white fills the new corners) and the
 * box is on the turned photo, as the editor showed it. With shape "oval",
 * everything outside the oval that fits the box is made white, so a backing
 * card behind a round pin never reaches the clean-up.
 */
export async function cropFromSource(source: Buffer, box: PinBox, rotate = 0, shape: CropShape = "box"): Promise<Buffer> {
  if (rotate) {
    source = await sharp(source).rotate(rotate, { background: { r: 255, g: 255, b: 255 } }).jpeg({ quality: 92 }).toBuffer();
  }
  const { width = 0, height = 0 } = await sharp(source).metadata();
  if (!width || !height) throw new Error("The first upload couldn't be read.");
  const [l, t, r, b] = box;
  const asBox: Box = { x: l, y: t, w: r - l, h: b - t };
  const cut = await cropBox(source, width, height, asBox, 0, ADMIN_CROP_MAX_SIDE);
  return shape === "oval" ? whiteOutsideOval(cut) : cut;
}

/** White over everything outside the oval that fills the photo (a JPEG back). */
export async function whiteOutsideOval(photo: Buffer): Promise<Buffer> {
  const { width = 0, height = 0 } = await sharp(photo).metadata();
  if (!width || !height) throw new Error("The crop couldn't be read.");
  const rx = width / 2; const ry = height / 2;
  // The whole frame, minus the oval (even-odd), filled white.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`
    + `<path fill="#fff" fill-rule="evenodd" d="M0 0H${width}V${height}H0Z M${rx} 0A${rx} ${ry} 0 1 0 ${rx} ${height}A${rx} ${ry} 0 1 0 ${rx} 0Z"/></svg>`;
  return sharp(photo).composite([{ input: Buffer.from(svg) }]).jpeg({ quality: 92 }).toBuffer();
}

/** `inner` (fractions of a crop) as fractions of the photo that crop was cut from with `outer`. */
export function composeBox(outer: PinBox, inner: PinBox): PinBox {
  const [l, t, r, b] = outer;
  const w = r - l;
  const h = b - t;
  return [l + inner[0] * w, t + inner[1] * h, l + inner[2] * w, t + inner[3] * h];
}

/**
 * The box to cut from the first upload. The editor sends it on the first
 * upload (`on: "source"`). An older app draws it on the photo it was shown
 * (the current one): that is the first upload while the photo hasn't been
 * cropped, else it is mapped through the saved crop. null: an older crop
 * with no saved box, so the box can only be cut from the current photo.
 */
export function sourceBoxFor(
  item: { original_path: string; description?: unknown },
  box: PinBox,
  on: unknown,
): PinBox | null {
  if (on === "source" || !isManualCrop(item.original_path)) return box;
  const saved = savedAdminCrop(item.description);
  return saved ? composeBox(saved.box, box) : null;
}
