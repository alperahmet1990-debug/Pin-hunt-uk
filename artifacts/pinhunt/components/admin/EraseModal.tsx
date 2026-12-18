/**
 * Eraser for a cleaned bulk photo (Admin → eBay Seller Photos → Erase leftovers).
 *
 * After clean-up, bits of a backing card, a stand or a sticker can still touch
 * the pin. Paint over them here: the strokes are painted white on the cleaned
 * photo on the server (POST /admin/bulk-images/items/:id/erase) as a new
 * cleaned file. A live photo stays on its pin until "Publish new crop". No
 * Pixian call. "Undo all erasing" goes back to the photo as it was cleaned.
 *
 * Strokes are sent as fractions of the photo ({ r, points }), r being the
 * brush radius as a fraction of the photo's shorter side, so they don't depend
 * on the size the photo is shown at.
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions,
  type GestureResponderEvent,
} from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius } from '@/constants/theme';
import { useAdminFetch } from '@/components/admin/BulkCropModal';
import { WithReference, sheetMaxWidth } from '@/components/admin/ReferencePane';
import { SHAPES, shapeStroke, type KeepShape } from '@/components/admin/shapes';

export interface EraseStroke { r: number; points: Array<[number, number]>; fill?: boolean; outside?: boolean }
type EraseTool = 'brush' | 'shape';

/** Brush sizes: radius as a fraction of the photo's shorter side. */
export const BRUSHES: Array<[string, number]> = [['Small', 0.012], ['Medium', 0.025], ['Large', 0.05]];
/** Points closer than this (fraction of the photo) are not kept, so a long stroke stays small. */
const MIN_STEP = 0.004;

/** Add a point to a stroke unless it is right next to the last one. */
export function addPoint(points: Array<[number, number]>, p: [number, number]): Array<[number, number]> {
  const last = points[points.length - 1];
  if (last && Math.hypot(p[0] - last[0], p[1] - last[1]) < MIN_STEP) return points;
  return [...points, [Math.round(p[0] * 10_000) / 10_000, Math.round(p[1] * 10_000) / 10_000]];
}

/** The SVG path of a stroke drawn w×h. */
export function strokePath(points: Array<[number, number]>, w: number, h: number): string {
  return points.map(([x, y], i) => `${i ? 'L' : 'M'}${(x * w).toFixed(1)} ${(y * h).toFixed(1)}`).join('');
}

export function EraseModal({ itemId, onClose, onDone, reference = null }: {
  itemId: string; onClose: () => void;
  /** The Pin & Pop picture, shown beside the photo to compare against. */
  reference?: string | null;
  /** After saving (or undoing all erasing): the photo now waits to be published again. */
  onDone: (result: { erased: boolean }) => void;
}) {
  const colors = useColors();
  const api = useAdminFetch();
  const win = useWindowDimensions();
  const [photo, setPhoto] = useState<{ url: string | null; erased: boolean } | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [strokes, setStrokes] = useState<EraseStroke[]>([]);
  const [drawing, setDrawing] = useState<EraseStroke | null>(null);
  const [brush, setBrush] = useState(BRUSHES[1][1]);
  const [tool, setTool] = useState<EraseTool>('brush');
  const [shapeKind, setShapeKind] = useState<KeepShape>('rect');
  const [outside, setOutside] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = useRef<EraseStroke | null>(null);
  const start = useRef<[number, number] | null>(null);

  useEffect(() => {
    let live = true;
    api(`/items/${itemId}`)
      .then((d: { item?: { cleanedUrl?: string | null }; erased?: boolean }) => {
        if (live) setPhoto({ url: d.item?.cleanedUrl ?? null, erased: !!d.erased });
      })
      .catch((e: unknown) => { if (live) { setPhoto({ url: null, erased: false }); setError(e instanceof Error ? e.message : 'Could not load the photo.'); } });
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
    if (tool === 'shape') { start.current = at(e); current.current = null; setDrawing(null); return; }
    current.current = { r: brush, points: [at(e)] };
    setDrawing(current.current);
  };
  const move = (e: GestureResponderEvent) => {
    if (start.current) {
      const s = shapeStroke(shapeKind, start.current, at(e), W, H);
      current.current = s && (outside ? { ...s, outside: true } : s);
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
    if (s) setStrokes((all) => [...all, s]);
  };

  const send = async (body: object, erased: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await api(`/items/${itemId}/erase`, body);
      onDone({ erased });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
      setBusy(false);
    }
  };

  const shown = drawing && !drawing.fill ? [...strokes, drawing] : strokes;
  const paint = (s: EraseStroke, i: number) => {
    if (s.points.length === 1) return <Circle key={i} cx={s.points[0][0] * W} cy={s.points[0][1] * H} r={s.r * side} fill="#ffffff" />;
    const d = strokePath(s.points, W, H);
    if (s.outside) return <Path key={i} d={`M0 0H${W}V${H}H0Z${d}Z`} fill="#ffffff" fillRule="evenodd" />;
    if (s.fill) return <Path key={i} d={`${d}Z`} fill="#ffffff" />;
    return <Path key={i} d={d} stroke="#ffffff" strokeWidth={s.r * 2 * side} strokeLinecap="round" strokeLinejoin="round" fill="none" />;
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={eraseStyles.backdrop}>
        <ScrollView contentContainerStyle={eraseStyles.scroll} style={{ width: '100%' }}>
          <View style={[eraseStyles.sheet, { backgroundColor: colors.homeSurface, maxWidth: sheetMaxWidth(reference, win.width) }]} testID="erase-modal">
            <Text style={[eraseStyles.h3, { color: colors.homeInk }]}>Erase leftovers</Text>
            <Text style={[eraseStyles.meta, { color: colors.homeMuted }]}>
              Paint over anything that isn't the pin (a card edge, a stand, a sticker). It turns white. For clean straight or round edges, use Shape: drag a rectangle, square, circle or oval to whiten inside it, or pick Outside and drag round the pin to whiten everything else. The pin keeps its current photo until you publish this one.
            </Text>
            <WithReference url={reference}>
            <View style={{ width: W, height: H, alignSelf: 'center', backgroundColor: '#ffffff', borderWidth: 1, borderColor: colors.homeLine }}>
              {photo?.url && natural ? (
                <Image source={{ uri: photo.url }} style={{ width: W, height: H }} testID="erase-photo" accessibilityLabel="Cleaned photo" />
              ) : photo && !photo.url ? (
                <Text style={[eraseStyles.meta, { color: colors.homeMuted, padding: 16 }]}>There's no cleaned photo to erase on yet.</Text>
              ) : <ActivityIndicator style={{ marginTop: 40 }} color={colors.homeCoral} />}
              {natural && (
                <Svg width={W} height={H} style={StyleSheet.absoluteFill} pointerEvents="none">
                  {shown.map(paint)}
                  {drawing?.fill && (
                    <Path d={`${strokePath(drawing.points, W, H)}Z`} stroke={colors.homeCoral} strokeWidth={2} fill="none" />
                  )}
                </Svg>
              )}
              <View testID="erase-surface"
                style={[StyleSheet.absoluteFill, Platform.OS === 'web' ? ({ cursor: 'crosshair', userSelect: 'none', touchAction: 'none' } as object) : null]}
                onStartShouldSetResponder={() => !!natural && !busy}
                onMoveShouldSetResponder={() => !!natural && !busy}
                onResponderGrant={begin}
                onResponderMove={move}
                onResponderRelease={end}
                onResponderTerminate={end} />
            </View>
            </WithReference>

            <View style={eraseStyles.row} testID="erase-tool">
              <Text style={[eraseStyles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>Tool</Text>
              <Chip label="Brush" on={tool === 'brush'} onPress={() => setTool('brush')} />
              <Chip label="Shape" on={tool === 'shape'} onPress={() => setTool('shape')} />
            </View>
            {tool === 'brush' ? (
              <View style={eraseStyles.row} testID="erase-brush">
                <Text style={[eraseStyles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>Brush</Text>
                {BRUSHES.map(([label, r]) => (
                  <Chip key={label} label={label} on={brush === r} onPress={() => setBrush(r)} />
                ))}
              </View>
            ) : (
              <>
                <View style={eraseStyles.row} testID="erase-shape">
                  <Text style={[eraseStyles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>Shape</Text>
                  {SHAPES.map(([k, label]) => <Chip key={k} label={label} on={shapeKind === k} onPress={() => setShapeKind(k)} />)}
                </View>
                <View style={eraseStyles.row} testID="erase-side">
                  <Text style={[eraseStyles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>Whiten</Text>
                  <Chip label="Inside" on={!outside} onPress={() => setOutside(false)} />
                  <Chip label="Outside" on={outside} onPress={() => setOutside(true)} />
                </View>
              </>
            )}
            {error && <Text style={{ color: colors.destructive, fontSize: 13 }}>{error}</Text>}
            <View style={eraseStyles.row}>
              <Chip label="Cancel" onPress={onClose} disabled={busy} />
              <Chip label="Undo stroke" icon="corner-up-left" onPress={() => setStrokes((s) => s.slice(0, -1))} disabled={busy || !strokes.length} />
              <Chip label="Clear" onPress={() => setStrokes([])} disabled={busy || !strokes.length} />
              {photo?.erased && (
                <Chip label="Undo all erasing" icon="rotate-ccw" onPress={() => send({ restore: true }, false)} disabled={busy} />
              )}
              <Chip primary label={busy ? 'Saving…' : 'Save'} icon="check" disabled={busy || !strokes.length}
                onPress={() => send({ strokes }, true)} />
            </View>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

export function Chip({ label, onPress, on, primary, disabled, icon }: {
  label: string; onPress: () => void; on?: boolean; primary?: boolean; disabled?: boolean;
  icon?: React.ComponentProps<typeof Feather>['name'];
}) {
  const colors = useColors();
  const filled = primary || on;
  const fg = filled ? colors.homeSurface : colors.homeInk;
  return (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, ...(on !== undefined ? { selected: on } : {}) }}
      style={[eraseStyles.chip, { backgroundColor: filled ? colors.homeCoral : 'transparent', borderColor: filled ? colors.homeCoral : colors.homeLine, opacity: disabled ? 0.5 : 1 }]}>
      {icon && <Feather name={icon} size={14} color={fg} />}
      <Text style={{ color: fg, fontSize: 14, fontFamily: 'Inter_600SemiBold' }}>{label}</Text>
    </Pressable>
  );
}

export const eraseStyles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)' },
  scroll: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  sheet: { borderRadius: radius.lg, padding: 16, gap: 10, maxWidth: 680, width: '100%' },
  h3: { fontSize: 16, fontFamily: 'Inter_600SemiBold' },
  meta: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 14, borderRadius: radius.md, borderWidth: 1 },
});
