/**
 * Shapes for the photo editors (Admin → eBay Seller Photos): drag a
 * rectangle, square, circle or oval for clean straight or round edges. A
 * shape is sent as a filled outline: { r, points, fill: true }.
 */
export type KeepShape = 'rect' | 'square' | 'circle' | 'oval';
export interface ShapeStroke { r: number; points: Array<[number, number]>; fill: true }

/** The outline's line: thin, so drawing round the hair keeps it close. */
export const OUTLINE_R = 0.004;

export const SHAPES: Array<[KeepShape, string]> = [['rect', 'Rectangle'], ['square', 'Square'], ['circle', 'Circle'], ['oval', 'Oval']];
const round4 = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 10_000) / 10_000;

/**
 * The shape dragged from a to b (0…1 of a w×h photo) as a filled outline, or
 * null when it is too small to mean anything. A square or circle has equal
 * sides on screen and stays inside the photo; a rectangle or oval fits the drag.
 */
export function shapeStroke(kind: KeepShape, a: [number, number], b: [number, number], w: number, h: number): ShapeStroke | null {
  let dx = (b[0] - a[0]) * w;
  let dy = (b[1] - a[1]) * h;
  if (kind === 'square' || kind === 'circle') {
    const room = Math.min(dx >= 0 ? (1 - a[0]) * w : a[0] * w, dy >= 0 ? (1 - a[1]) * h : a[1] * h);
    const side = Math.min(Math.max(Math.abs(dx), Math.abs(dy)), room);
    dx = Math.sign(dx || 1) * side;
    dy = Math.sign(dy || 1) * side;
  }
  if (Math.abs(dx) < 0.02 * Math.min(w, h) || Math.abs(dy) < 0.02 * Math.min(w, h)) return null;
  const x0 = a[0] * w, y0 = a[1] * h, x1 = x0 + dx, y1 = y0 + dy;
  let pts: Array<[number, number]>;
  if (kind === 'square' || kind === 'rect') {
    pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
  } else {
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(dx) / 2, ry = Math.abs(dy) / 2;
    pts = Array.from({ length: 73 }, (_, i) => {
      const t = (i / 72) * 2 * Math.PI;
      return [cx + rx * Math.cos(t), cy + ry * Math.sin(t)] as [number, number];
    });
  }
  return { r: OUTLINE_R, points: pts.map(([x, y]) => [round4(x / w), round4(y / h)]), fill: true };
}
