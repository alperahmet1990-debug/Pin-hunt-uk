/**
 * Keep brush (Admin → eBay Seller Photos → Paint what to keep).
 *
 * For pins the clean-up over-cleans: a black-haired character on a black
 * backing card loses its hair, because Pixian can't tell the hair from the
 * card. Here the admin paints over the pin on the photo BEFORE clean-up (the
 * crop), and everything not painted turns white, framed like a clean-up
 * (POST /admin/bulk-images/items/:id/keep). No Pixian call. The result is a
 * new cleaned photo: the pin keeps its live photo until "Publish new crop",
 * and "Back to Pixian's clean-up" undoes it.
 *
 * Tools: Shape (drag a square, circle or oval over the pin; the inside is
 * kept, sent as a filled outline), Outline (draw round the pin; the inside is
 * kept), Paint (keep where painted) and Unpaint (take back what was painted by
 * mistake). Strokes apply in order, so start with a shape, then paint or
 * unpaint the edges. What won't be kept is shown faded.
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Image, Modal, Platform, ScrollView, StyleSheet, Text, View, useWindowDimensions,
  type GestureResponderEvent,
} from 'react-native';
import Svg, { Circle, Defs, Mask, Path, Rect } from 'react-native-svg';
import { useColors } from '@/hooks/useColors';
import { useAdminFetch } from '@/components/admin/BulkCropModal';
import { WithReference, sheetMaxWidth } from '@/components/admin/ReferencePane';
import { BRUSHES, Chip, addPoint, eraseStyles as styles, strokePath, type EraseStroke } from '@/components/admin/EraseModal';

export interface KeepStroke extends EraseStroke { fill?: boolean; cut?: boolean }
export type KeepTool = 'shape' | 'outline' | 'paint' | 'unpaint';
export type KeepShape = 'square' | 'circle' | 'oval';

/** The outline's line: thin, so drawing round the hair keeps it close. */
export const OUTLINE_R = 0.004;

/** A finished stroke for the tool: an outline is filled inside; unpaint takes away. */
export function strokeFor(tool: KeepTool, brush: number, points: Array<[number, number]>): KeepStroke {
  if (tool === 'outline') return { r: OUTLINE_R, points, fill: true };
  return tool === 'unpaint' ? { r: brush, points, cut: true } : { r: brush, points };
}

const TOOLS: Array<[KeepTool, string]> = [['shape', 'Shape'], ['outline', 'Outline'], ['paint', 'Paint'], ['unpaint', 'Unpaint']];
const SHAPES: Array<[KeepShape, string]> = [['square', 'Square'], ['circle', 'Circle'], ['oval', 'Oval']];
const round4 = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 10_000) / 10_000;

/**
 * The shape dragged from a to b (0…1 of a w×h photo) as a filled outline, or
 * null when it is too small to mean anything. A square or circle has equal
 * sides on screen and stays inside the photo.
 */
export function shapeStroke(kind: KeepShape, a: [number, number], b: [number, number], w: number, h: number): KeepStroke | null {
  let dx = (b[0] - a[0]) * w;
  let dy = (b[1] - a[1]) * h;
  if (kind !== 'oval') {
    const room = Math.min(dx >= 0 ? (1 - a[0]) * w : a[0] * w, dy >= 0 ? (1 - a[1]) * h : a[1] * h);
    const side = Math.min(Math.max(Math.abs(dx), Math.abs(dy)), room);
    dx = Math.sign(dx || 1) * side;
    dy = Math.sign(dy || 1) * side;
  }
  if (Math.abs(dx) < 0.02 * Math.min(w, h) || Math.abs(dy) < 0.02 * Math.min(w, h)) return null;
  const x0 = a[0] * w, y0 = a[1] * h, x1 = x0 + dx, y1 = y0 + dy;
  let pts: Array<[number, number]>;
  if (kind === 'square') {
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

export function KeepModal({ itemId, onClose, onDone, reference = null }: {
  itemId: string; onClose: () => void;
  /** The Pin & Pop picture, shown beside the photo to compare against. */
  reference?: string | null;
  /** After saving (or going back to Pixian's clean-up): the photo now waits to be published again. */
  onDone: (result: { kept: boolean }) => void;
}) {
  const colors = useColors();
  const api = useAdminFetch();
  const win = useWindowDimensions();
  const [photo, setPhoto] = useState<{ url: string | null; edited: boolean } | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [strokes, setStrokes] = useState<KeepStroke[]>([]);
  const [drawing, setDrawing] = useState<KeepStroke | null>(null);
  const [tool, setTool] = useState<KeepTool>('shape');
  const [shapeKind, setShapeKind] = useState<KeepShape>('oval');
  const start = useRef<[number, number] | null>(null);
  const [brush, setBrush] = useState(BRUSHES[1][1]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef<KeepStroke | null>(null);

  useEffect(() => {
    let live = true;
    api(`/items/${itemId}`)
      .then((d: { item?: { originalUrl?: string | null }; erased?: boolean }) => {
        if (live) setPhoto({ url: d.item?.originalUrl ?? null, edited: !!d.erased });
      })
      .catch((e: unknown) => { if (live) { setPhoto({ url: null, edited: false }); setError(e instanceof Error ? e.message : 'Could not load the photo.'); } });
    return () => { live = false; };
  }, [api, itemId]);

  useEffect(() => {
    if (!photo?.url) return;
    Image.getSize(photo.url, (w, h) => setNatural({ w, h }), () => setError('Could not load the photo.'));
  }, [photo?.url]);

  const maxW = Math.min(win.width - 48, 640);
  const maxH = win.height * 0.55;
  const scale = natural ? Math.min(maxW / natural.w, maxH / natural.h) : 1;
  const W = natural ? natural.w * scale : maxW;
  const H = natural ? natural.h * scale : maxW;
  const side = Math.min(W, H);

  const at = (e: GestureResponderEvent): [number, number] => [
    Math.max(0, Math.min(1, e.nativeEvent.locationX / W)),
    Math.max(0, Math.min(1, e.nativeEvent.locationY / H)),
  ];
  const begin = (e: GestureResponderEvent) => {
    if (tool === 'shape') {
      start.current = at(e);
      current.current = null;
      setDrawing(null);
      return;
    }
    current.current = strokeFor(tool, brush, addPoint([], at(e)));
    setDrawing(current.current);
  };
  const move = (e: GestureResponderEvent) => {
    if (start.current) {
      current.current = shapeStroke(shapeKind, start.current, at(e), W, H);
      setDrawing(current.current);
      return;
    }
    const s = current.current;
    if (!s) return;
    const points = addPoint(s.points, at(e));
    if (points === s.points) return;
    current.current = { ...s, points };
    setDrawing(current.current);
  };
  const end = () => {
    const s = current.current;
    current.current = null;
    start.current = null;
    setDrawing(null);
    // A tap with the outline tool keeps nothing: leave it out.
    if (s && !(s.fill && s.points.length < 3)) setStrokes((all) => [...all, s]);
  };

  const send = async (path: string, body: object, kept: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/items/${itemId}/${path}`, body);
      onDone({ kept });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
      setBusy(false);
    }
  };

  const shown = drawing && !drawing.fill ? [...strokes, drawing] : strokes;
  // Mask: white shows the fade, black (kept) shows the photo as it is.
  const shape = (s: KeepStroke, i: number) => {
    const c = s.cut ? '#ffffff' : '#000000';
    if (s.points.length === 1) return <Circle key={i} cx={s.points[0][0] * W} cy={s.points[0][1] * H} r={s.r * side} fill={c} />;
    const d = strokePath(s.points, W, H);
    return (
      <React.Fragment key={i}>
        {s.fill && s.points.length >= 3 && <Path d={`${d}Z`} fill={c} />}
        <Path d={d} stroke={c} strokeWidth={s.r * 2 * side} strokeLinecap="round" strokeLinejoin="round" fill="none" />
      </React.Fragment>
    );
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <ScrollView contentContainerStyle={styles.scroll} style={{ width: '100%' }}>
          <View style={[styles.sheet, { backgroundColor: colors.homeSurface, maxWidth: sheetMaxWidth(reference, win.width) }]} testID="keep-modal">
            <Text style={[styles.h3, { color: colors.homeInk }]}>Paint what to keep</Text>
            <Text style={[styles.meta, { color: colors.homeMuted }]}>
              For pins the clean-up cut too much from (black hair on a black card). Start with a Shape (drag a square, circle or oval over the pin), or draw round it with Outline, then Paint or Unpaint the edges. Everything faded turns white. Unpaint takes back a mistake. No clean-up is used: what you keep stays exactly as photographed.
            </Text>
            <WithReference url={reference}>
            <View style={{ width: W, height: H, alignSelf: 'center', backgroundColor: '#ffffff', borderWidth: 1, borderColor: colors.homeLine }}>
              {photo?.url && natural ? (
                <Image source={{ uri: photo.url }} style={{ width: W, height: H }} testID="keep-photo" accessibilityLabel="Photo before clean-up" />
              ) : photo && !photo.url ? (
                <Text style={[styles.meta, { color: colors.homeMuted, padding: 16 }]}>This photo couldn't be loaded.</Text>
              ) : <ActivityIndicator style={{ marginTop: 40 }} color={colors.homeCoral} />}
              {natural && (
                <Svg width={W} height={H} style={StyleSheet.absoluteFill} pointerEvents="none" testID="keep-preview">
                  <Defs>
                    <Mask id={`keep-${itemId}`} x="0" y="0" width={W} height={H} maskUnits="userSpaceOnUse">
                      <Rect x="0" y="0" width={W} height={H} fill="#ffffff" />
                      {shown.map(shape)}
                    </Mask>
                  </Defs>
                  <Rect x="0" y="0" width={W} height={H} fill="#ffffff" opacity={0.72} mask={`url(#keep-${itemId})`} />
                  {drawing?.fill && (
                    <Path d={`${strokePath(drawing.points, W, H)}${start.current ? 'Z' : ''}`} stroke={colors.homeCoral} strokeWidth={2}
                      strokeLinecap="round" strokeLinejoin="round" fill="none" />
                  )}
                </Svg>
              )}
              <View testID="keep-surface"
                style={[StyleSheet.absoluteFill, Platform.OS === 'web' ? ({ cursor: 'crosshair', userSelect: 'none', touchAction: 'none' } as object) : null]}
                onStartShouldSetResponder={() => !!natural && !busy}
                onMoveShouldSetResponder={() => !!natural && !busy}
                onResponderGrant={begin}
                onResponderMove={move}
                onResponderRelease={end}
                onResponderTerminate={end} />
            </View>
            </WithReference>

            <View style={styles.row} testID="keep-tool">
              <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>Tool</Text>
              {TOOLS.map(([t, label]) => <Chip key={t} label={label} on={tool === t} onPress={() => setTool(t)} />)}
            </View>
            {tool === 'shape' && (
              <View style={styles.row} testID="keep-shape">
                <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>Shape</Text>
                {SHAPES.map(([k, label]) => <Chip key={k} label={label} on={shapeKind === k} onPress={() => setShapeKind(k)} />)}
              </View>
            )}
            {(tool === 'paint' || tool === 'unpaint') && (
              <View style={styles.row} testID="keep-brush">
                <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>Brush</Text>
                {BRUSHES.map(([label, r]) => <Chip key={label} label={label} on={brush === r} onPress={() => setBrush(r)} />)}
              </View>
            )}
            {error && <Text style={{ color: colors.destructive, fontSize: 13 }}>{error}</Text>}
            <View style={styles.row}>
              <Chip label="Cancel" onPress={onClose} disabled={busy} />
              <Chip label="Undo stroke" icon="corner-up-left" onPress={() => setStrokes((s) => s.slice(0, -1))} disabled={busy || !strokes.length} />
              <Chip label="Clear" onPress={() => setStrokes([])} disabled={busy || !strokes.length} />
              {photo?.edited && (
                <Chip label="Back to Pixian's clean-up" icon="rotate-ccw" onPress={() => send('erase', { restore: true }, false)} disabled={busy} />
              )}
              <Chip primary label={busy ? 'Saving…' : 'Save'} icon="check" disabled={busy || !strokes.some((s) => !s.cut)}
                onPress={() => send('keep', { strokes }, true)} />
            </View>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}
