/**
 * Adjusting a box on a photo with corner handles: the board scanner
 * (app/admin/board-scan/[id].tsx) and the Bulk Image Matcher's crop editor
 * (BulkCropModal.tsx). Kept out of the route files so expo-router never
 * treats a route module as a library.
 */
import React, { useMemo, useRef } from 'react';
import { PanResponder, View } from 'react-native';

/** A box as fractions of the photo. */
export interface Box { x: number; y: number; w: number; h: number }

export type BoxHandle = 'tl' | 'tr' | 'bl' | 'br' | 'move';
/** Smallest box side while adjusting, as a fraction of the photo. */
export const MIN_BOX_SIDE = 0.02;

/**
 * A box after dragging one of its handles by (dx, dy), all as fractions of
 * the photo: a corner moves that corner (the opposite one stays put), the
 * middle moves the whole box. Kept on the photo and never smaller than
 * `minSide` (MIN_BOX_SIDE unless the caller needs bigger, e.g. the bulk crop).
 */
export function adjustBox(start: Box, handle: BoxHandle, dx: number, dy: number, minSide = MIN_BOX_SIDE): Box {
  if (handle === 'move') {
    const x = Math.max(0, Math.min(1 - start.w, start.x + dx));
    const y = Math.max(0, Math.min(1 - start.h, start.y + dy));
    return { ...start, x, y };
  }
  let left = start.x; let top = start.y; let right = start.x + start.w; let bottom = start.y + start.h;
  if (handle === 'tl' || handle === 'bl') left = Math.max(0, Math.min(right - minSide, left + dx));
  if (handle === 'tr' || handle === 'br') right = Math.min(1, Math.max(left + minSide, right + dx));
  if (handle === 'tl' || handle === 'tr') top = Math.max(0, Math.min(bottom - minSide, top + dy));
  if (handle === 'bl' || handle === 'br') bottom = Math.min(1, Math.max(top + minSide, bottom + dy));
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** One draggable part of the box being adjusted: reports how far it was dragged, in points. */
export function DragHandle({ style, onStart, onMove, label }: {
  style: object; onStart: () => void; onMove: (dx: number, dy: number) => void; label: string;
}) {
  const cb = useRef({ onStart, onMove });
  cb.current = { onStart, onMove };
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    // Keep the drag: don't let the page scroll take it over.
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => cb.current.onStart(),
    onPanResponderMove: (_e, g) => cb.current.onMove(g.dx, g.dy),
  }), []);
  return <View accessibilityLabel={label} style={style} {...responder.panHandlers} />;
}
